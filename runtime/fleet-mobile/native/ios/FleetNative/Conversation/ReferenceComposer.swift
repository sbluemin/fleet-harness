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
  @Published fileprivate(set) var isFocused = false
  fileprivate(set) weak var view: UITextView?
  fileprivate var apply: ((ComposerDocument, Int) -> Void)?
  fileprivate var snapshot: (() -> ComposerDocument)?

  /// Only a Commodore conversation has `/` commands. A room keeps the slash as text.
  var allowsCommands = false
  /// Restored on the first render and reported on every change, so a draft keeps its caret.
  var selection: NSRange?
  var onSelectionChange: ((NSRange) -> Void)?
  fileprivate var wantsFocus = false

  func dismiss() { token = nil }

  /// Puts the caret after text that was filled in from outside the editor.
  func focusAtEnd() {
    wantsFocus = true
    DispatchQueue.main.async { [weak self] in self?.focusIfPossible() }
  }

  fileprivate func focusIfPossible() {
    guard wantsFocus, let view, view.window != nil else { return }
    wantsFocus = false
    if view.markedTextRange == nil {
      view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
    }
    view.becomeFirstResponder()
  }

  fileprivate func report(_ range: NSRange) {
    guard selection != range else { return }
    selection = range
    onSelectionChange?(range)
  }

  /// Removes the typed `@query` or `/command` after its row ran an action instead of inserting a chip.
  func consumeToken() {
    guard let view, var document = snapshot?(), let token,
          token == document.token(at: view.selectedRange, commands: allowsCommands) else { return }
    if view.markedTextRange != nil { view.unmarkText() }
    let caret = document.replace(token.range, with: "")
    apply?(document, caret)
  }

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
          token == document.token(at: view.selectedRange, commands: allowsCommands),
          !document.ids.contains(candidate.id),
          candidate.reference.map(document.canInsert) ?? true else { return }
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

/// One row of the floating list above a composer.
struct ComposerDeckItem: Identifiable {
  let id: String
  let label: String
  var detail: String? = nil
  var value: String? = nil
  var indented = false
  var enabled = true
  var checked = false
  var opensMore = false
  var isSwarm = false
  var swarmReferenceId: String? = nil
  let icon: AnyView
  let action: () -> Void
}

struct ComposerDeckSection: Identifiable {
  let id: String
  var title: String? = nil
  var hint: String? = nil
  var items: [ComposerDeckItem]
}

/// The one deck both composers open for `@` and `/`.
struct ComposerDeckView: View {
  let sections: [ComposerDeckSection]
  var maxHeight: CGFloat = 184

  private static let rowHeight: CGFloat = 46
  private static let titleHeight: CGFloat = 30

  private var contentHeight: CGFloat {
    sections.reduce(0) { height, section in
      height + CGFloat(section.items.count) * Self.rowHeight + (section.title == nil ? 0 : Self.titleHeight)
    }
  }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(sections) { section in
          if let title = section.title {
            HStack(spacing: 8) {
              Text(title).accessibilityAddTraits(.isHeader)
              Spacer(minLength: 8)
              if let hint = section.hint { Text(hint).lineLimit(1) }
            }
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 14).padding(.top, 4)
            .frame(minHeight: Self.titleHeight)
          }
          ForEach(section.items) { row($0) }
        }
      }
    }
    .frame(height: min(maxHeight, contentHeight))
    .scrollBounceBehavior(.basedOnSize)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
    .clipShape(RoundedRectangle(cornerRadius: 18))
    .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(.secondary.opacity(0.2)))
  }

  private func row(_ item: ComposerDeckItem) -> some View {
    Button(action: item.action) {
      HStack(spacing: 10) {
        item.icon
        SwarmTitleView(
          item.label,
          mode: item.isSwarm ? ObjectiveExecutionMode.swarm : nil,
          referenceId: item.swarmReferenceId,
          textStyle: .subheadline
        )
        .font(.subheadline.weight(.medium)).lineLimit(1).layoutPriority(1)
        if let detail = item.detail, !detail.isEmpty {
          Text(detail).font(.footnote).foregroundStyle(FleetPalette.secondary).lineLimit(1)
        }
        Spacer(minLength: 4)
        if let value = item.value, !value.isEmpty {
          Text(value).font(.footnote).foregroundStyle(FleetPalette.secondary).lineLimit(1)
        }
        if item.checked {
          Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(FleetPalette.aurora)
        } else if item.opensMore {
          Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(FleetPalette.tertiary)
        }
      }
      .padding(.leading, item.indented ? 36 : 14).padding(.trailing, 14)
      .frame(minHeight: Self.rowHeight).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!item.enabled)
    .opacity(item.enabled ? 1 : 0.45)
    .accessibilityAddTraits(item.checked ? .isSelected : [])
    .accessibilityIdentifier(item.id)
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
        ComposerDeckView(sections: [ComposerDeckSection(id: "candidates", items: matches.map { candidate in
          ComposerDeckItem(id: "referenceCandidate:" + candidate.id, label: candidate.label,
                           icon: AnyView(avatar(candidate.id))) { state.select(candidate) }
        })])
      }
    }
  }
}

struct ReferenceTextView: UIViewRepresentable {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.displayScale) private var displayScale
  @Environment(\.objectiveReferenceModes) private var referenceModes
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
  /// Sent messages only: chips of targets that can be opened respond to a tap.
  var onOpen: ((ComposerCandidate) -> Void)?

  private var attributes: [NSAttributedString.Key: Any] {
    [.font: UIFont.systemFont(ofSize: fontSize), .foregroundColor: foreground]
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UITextView {
    let view = ReferenceInput(frame: .zero, textContainer: nil)
    view.backgroundColor = .clear
    view.isEditable = state != nil
    view.isSelectable = state != nil
    view.isUserInteractionEnabled = state != nil || onOpen != nil
    if state == nil, onOpen != nil {
      view.addGestureRecognizer(UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.openChip)))
    }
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
      view.enteredWindow = { [weak state] in state?.focusIfPossible() }
      let toolbar = UIToolbar()
      let done = UIBarButtonItem(image: UIImage(systemName: "keyboard.chevron.compact.down"), style: .plain,
                                 target: view, action: #selector(UIResponder.resignFirstResponder))
      done.tintColor = UIColor(FleetPalette.secondary)
      done.accessibilityLabel = FleetAppLanguage.isKorean ? "키보드 닫기" : "Dismiss keyboard"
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
    coordinator.attachedView = view
    coordinator.syncReferenceSubscriptions(for: document, store: referenceModes, candidates: candidates)
    view.accessibilityIdentifier = identifier
    view.accessibilityLabel = label
    if state == nil { view.accessibilityValue = document.serialized(names: [:]) }
    if old.candidates != candidates || old.fontSize != fontSize || old.foreground != foreground || old.colorScheme != colorScheme || old.referenceModes !== referenceModes {
      coordinator.needsStyle = true
    }
    guard view.markedTextRange == nil else { return }
    if coordinator.rendered != document || coordinator.needsStyle {
      if let rendered = coordinator.rendered, state != nil, rendered.isIdentical(to: document) {
        coordinator.restyle(document, in: view)
        return
      }
      let end = document.text.utf16.count
      let restored = coordinator.rendered == nil ? state?.selection : nil
      let caret = coordinator.rendered == nil || state?.wantsFocus == true ? restored?.location ?? end : view.selectedRange.location
      coordinator.render(document, caret: caret, in: view)
      if let restored, NSMaxRange(restored) <= end { view.selectedRange = restored }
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
      let chipMode = current?.executionMode
        ?? chip.executionMode
        ?? chip.reference?.objectiveId.flatMap { referenceModes?.knownMode(for: $0) }
      let isSwarm = ObjectiveExecutionMode.isSwarm(chipMode)
      let attachment = ReferenceAttachment(data: nil, ofType: nil)
      attachment.candidate = chip
      let size = min(17, max(13, fontSize - 2))
      let glyphSize: CGFloat = isSwarm ? size * SwarmGlyphDrawing.emSizeRatio : 0
      let glyphExtra: CGFloat = isSwarm ? glyphSize + 3 : 0
      let width = ceil((name as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: size, weight: .semibold)]).width)
      attachment.bounds = CGRect(x: 0, y: -5, width: min(width + 36 + glyphExtra, 184), height: size + 9)
      let badge = HStack(spacing: 3) {
        Color.clear.frame(width: 16, height: 16)
        if isSwarm {
          SwarmGlyphShape()
            .stroke(
              style: StrokeStyle(
                lineWidth: SwarmGlyphDrawing.strokeWidth(for: glyphSize),
                lineCap: .round,
                lineJoin: .round
              )
            )
            .frame(width: glyphSize, height: glyphSize)
        }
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
    weak var attachedView: UITextView?
    private var updating = false
    private var modeSubscriptions: [String: SwarmSubscriptionHolder] = [:]
    private weak var subscribedStore: ObjectiveReferenceModesStore?

    init(_ parent: ReferenceTextView) { self.parent = parent }

    deinit {
      let holders = modeSubscriptions.values
      for holder in holders {
        Task { @MainActor in holder.cancel() }
      }
    }

    func syncReferenceSubscriptions(
      for document: ComposerDocument,
      store: ObjectiveReferenceModesStore?,
      candidates: [ComposerCandidate]
    ) {
      if subscribedStore !== store {
        for holder in modeSubscriptions.values { holder.cancel() }
        modeSubscriptions.removeAll()
        subscribedStore = store
      }
      guard let store else { return }
      var needed = Set<String>()
      for chip in document.chips.values {
        let current = candidates.first { $0.id == chip.id }
        guard current?.executionMode == nil, chip.executionMode == nil,
              let objId = chip.reference?.objectiveId, !objId.isEmpty else { continue }
        needed.insert(objId)
      }
      for (id, holder) in modeSubscriptions where !needed.contains(id) {
        holder.cancel()
        modeSubscriptions.removeValue(forKey: id)
      }
      for id in needed where modeSubscriptions[id] == nil {
        let holder = SwarmSubscriptionHolder()
        holder.replace(
          store.subscribe(id) { [weak self] _ in
            guard let self, let view = self.attachedView, view.markedTextRange == nil else { return }
            let doc = self.rendered ?? self.parent.document
            if self.parent.state != nil {
              self.restyle(doc, in: view)
            } else {
              self.render(doc, caret: 0, in: view)
            }
          }
        )
        modeSubscriptions[id] = holder
      }
    }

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

    /// Another text size or theme is not an edit: the selection and scroll position stay.
    func restyle(_ value: ComposerDocument, in view: UITextView) {
      let selection = view.selectedRange, offset = view.contentOffset
      render(value, caret: selection.location, in: view)
      updating = true
      defer { updating = false }
      view.selectedRange = selection
      view.layoutIfNeeded()
      let limit = max(0, view.contentSize.height - view.bounds.height)
      view.contentOffset = CGPoint(x: 0, y: min(max(offset.y, 0), limit))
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
      if let state = parent.state {
        state.token = next.token(at: view.selectedRange, commands: state.allowsCommands)
        state.report(view.selectedRange)
      }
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
      state.token = value.token(at: view.selectedRange, commands: state.allowsCommands)
      if view.markedTextRange == nil && needsStyle { render(value, caret: view.selectedRange.location, in: view) }
    }

    func textViewDidChangeSelection(_ view: UITextView) {
      guard !updating, view.isFirstResponder, let state = parent.state else { return }
      let token = Self.snapshot(view).token(at: view.selectedRange, commands: state.allowsCommands)
      if state.token != token { state.token = token }
      state.report(view.selectedRange)
    }

    @objc func openChip(_ gesture: UITapGestureRecognizer) {
      guard let view = gesture.view as? ReferenceInput,
            let chip = view.reference(at: gesture.location(in: view)) else { return }
      parent.onOpen?(chip)
    }

    func textViewDidBeginEditing(_ view: UITextView) {
      parent.state?.isFocused = true
    }

    func textViewDidEndEditing(_ view: UITextView) {
      parent.state?.isFocused = false
      parent.state?.dismiss()
    }
  }
}

private final class ReferencePortrait: UIView {}

private final class ReferenceInput: UITextView {
  var send: (() -> Void)?
  var deleteReference: (() -> Bool)?
  var enteredWindow: (() -> Void)?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { enteredWindow?() }
  }

  func reference(at point: CGPoint) -> ComposerCandidate? {
    var found: ComposerCandidate?
    textStorage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: textStorage.length)) { item, range, stop in
      guard let candidate = (item as? ReferenceAttachment)?.candidate,
            // A chip is shorter than a comfortable touch target.
            chipFrame(at: range.location)?.insetBy(dx: -4, dy: -10).contains(point) == true else { return }
      found = candidate
      stop.pointee = true
    }
    return found
  }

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
