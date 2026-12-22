import SwiftUI

struct ChatFileSelection: Identifiable {
  let id = UUID()
  let file: MarkdownFileRef
  let speaker: String
  let scope: ChatFileScope
  let session: ConsoleSessionHandle
}

struct ChatFileContext {
  let session: ConsoleSessionHandle
  let roster: [CommodoreSummary]

  @MainActor
  func scope(for speaker: String, members: [String]) -> ChatFileScope? {
    guard session.isValid else { return nil }
    return .speaker(speaker, access: session.accessGrade, members: members, roster: roster)
  }

  @MainActor
  func opener(for speaker: String, members: @escaping () -> [String],
              selection: Binding<ChatFileSelection?>) -> ((MarkdownFileRef) -> Void)? {
    guard scope(for: speaker, members: members()) != nil else { return nil }
    return { file in
      guard let scope = scope(for: speaker, members: members()) else { return }
      selection.wrappedValue = ChatFileSelection(file: file, speaker: speaker, scope: scope, session: session)
    }
  }
}

extension EnvironmentValues {
  @Entry var chatFiles: ChatFileContext? = nil
}

/// Present above the transcript so that closing a preview leaves the scroll anchor intact.
struct ChatFilePresentation: ViewModifier {
  @Environment(\.chatFiles) private var context
  @Binding var selection: ChatFileSelection?
  let members: [String]

  private var current: Bool {
    guard let selection else { return true }
    return context?.session === selection.session
      && context?.scope(for: selection.speaker, members: members) == selection.scope
  }

  func body(content: Content) -> some View {
    content
      .sheet(item: $selection) { item in
        if current { ChatFileViewer(item: item) }
      }
      .onChange(of: current) { _, valid in
        if !valid { selection = nil }
      }
  }
}

private struct ChatFileViewer: View {
  let item: ChatFileSelection
  @Environment(\.dismiss) private var dismiss
  @State private var preview: ChatFilePreview?
  @State private var retry = 0
  @State private var copied: String?
  private var korean: Bool { FleetAppLanguage.isKorean }
  private var fileName: String { String(item.file.path.split(separator: "/").last ?? "") }

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        HStack(spacing: 12) {
          Text(verbatim: item.file.formattedCoordinate)
            .font(.system(.footnote, design: .monospaced))
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(3).truncationMode(.middle)
          Spacer(minLength: 0)
          copyButton(item.file.path, label: korean ? "경로 복사" : "Copy path", symbol: "link")
          if case .text(let text, _) = preview {
            copyButton(text, label: korean ? "텍스트 복사" : "Copy text", symbol: "doc.on.doc")
          }
        }
        .padding(.horizontal)
        .padding(.vertical, 6)
        Divider()
        Group {
          switch preview {
          case nil: ProgressView()
          case .image(let image, _):
            ZoomableFileImage(image: image)
              .clipped().background(.black)
          case .text(_, let lines):
            ChatFileSource(lines: lines, file: item.file)
          case .issue(let issue):
            VStack(spacing: 16) {
              Image(systemName: issue == .outsideTheater || issue == .readOnly ? "lock" : "doc.badge.ellipsis")
                .font(.largeTitle).foregroundStyle(FleetPalette.secondary)
              Text(issue.message(korean: korean)).multilineTextAlignment(.center)
              if issue == .failed {
                Button(korean ? "다시 시도" : "Retry") { retry += 1 }.buttonStyle(.bordered)
              }
            }
            .padding(28)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      .navigationTitle(Text(verbatim: fileName))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          if item.session.isValid {
            let label = korean ? "공유" : "Share"
            switch preview {
            case .text(let text, _):
              ShareLink(item: text) { Label(label, systemImage: "square.and.arrow.up") }
            case .image(let image, let data):
              ShareLink(item: SharedImage(data: data), preview: SharePreview(fileName, image: Image(uiImage: image))) {
                Label(label, systemImage: "square.and.arrow.up")
              }
            case .issue, nil: EmptyView()
            }
          }
        }
        ToolbarItem(placement: .cancellationAction) {
          Button { dismiss() } label: { Label(korean ? "닫기" : "Close", systemImage: "xmark") }
            .accessibilityIdentifier("chatFileClose")
        }
      }
    }
    .task(id: retry) {
      guard item.session.isValid else { return }
      preview = nil
      let result: ChatFilePreview
      do {
        result = try await item.session.chatFilePreview(item.file, scope: item.scope)
      } catch {
        result = .issue(.failed)
      }
      guard !Task.isCancelled, item.session.isValid else { return }
      preview = result
    }
  }

  private func copyButton(_ value: String, label: String, symbol: String) -> some View {
    Button {
      UIPasteboard.general.string = value
      copied = symbol
    } label: {
      Label(label, systemImage: copied == symbol ? "checkmark" : symbol)
        .labelStyle(.iconOnly).frame(width: 36, height: 36)
    }
    .task(id: copied) {
      guard copied == symbol else { return }
      try? await Task.sleep(for: .seconds(1.5))
      if !Task.isCancelled { copied = nil }
    }
  }
}

private struct ChatFileSource: View {
  let lines: [Substring]
  let file: MarkdownFileRef

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(spacing: 0) {
          ForEach(lines.indices, id: \.self) { index in
            let selected = file.line == index + 1
            HStack(spacing: 10) {
              Text(verbatim: String(index + 1))
                .foregroundStyle(selected ? Color.accentColor : .secondary)
                .frame(minWidth: 32, alignment: .trailing)
              if selected, let column = file.column {
                point(in: String(lines[index]), column: column)
              } else {
                ScrollView(.horizontal, showsIndicators: false) {
                  Text(verbatim: String(lines[index]))
                }
              }
            }
            .padding(.vertical, 4)
            .padding(.horizontal, 8)
            .background(selected ? Color.accentColor.opacity(0.15) : .clear)
            .id(index)
          }
        }
        .font(.system(.footnote, design: .monospaced))
        .padding(.vertical, 10)
      }
      .onAppear {
        if let line = file.line, lines.indices.contains(line - 1) {
          proxy.scrollTo(line - 1, anchor: .center)
        }
      }
    }
  }

  // Desktop columns are UTF-16 offsets. Keep composed characters intact.
  private func point(in line: String, column: Int) -> some View {
    let source = line as NSString
    let offset = min(column - 1, source.length)
    let range = offset == source.length ? NSRange(location: offset, length: 0)
      : source.rangeOfComposedCharacterSequence(at: offset)
    return ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 0) {
          Text(verbatim: source.substring(to: range.location))
          Text(verbatim: range.length == 0 ? " " : source.substring(with: range))
            .foregroundStyle(.white).background(Color.accentColor).id("point")
          Text(verbatim: source.substring(from: NSMaxRange(range)))
        }
      }
      .onAppear { proxy.scrollTo("point", anchor: .center) }
    }
  }
}
