import SwiftUI
import UIKit

// OpenUI 네이티브 뷰 — 판정은 OpenUIParser.swift가 하고 여기서는 그린다.
// 상호작용은 웹(openui-library.tsx)과 같다: 확정된 메시지에서 사람이 누를 때만 동작하고, 전송은 블록당 한 번이다.
// 전송·초안·내부 대상 열기는 호출부 포트(OpenUIPorts)로, 정식 HTTPS 링크는 openURL로 외부에서 연다.

/// 메시지 본문 래퍼. 그릴 `openui-lang` 펜스가 없으면(일반 글·일반 코드만 있거나 openui가 false) 원문을 그대로 prose에 넘긴다.
/// OpenUI 펜스가 있을 때만 나눠서 글은 prose 클로저, 같은 메시지의 일반 코드 펜스는 코드 상자, OpenUI 펜스는 카드로 그린다.
/// openui는 사령관·지휘관 AI 화자에만 true로 준다. 사람 글·구성원 글은 false라 기존 본문 그대로다.
struct FleetMessageBodyView<Prose: View>: View {
  let raw: String
  let isStreaming: Bool
  let openui: Bool
  let labels: OpenUILabels
  let fontSize: CGFloat
  let foreground: Color
  let ports: OpenUIPorts
  let prose: (String) -> Prose
  /// 공통 마크다운 모드에서 메시지 맨 앞 머리말(웹 frontmatter 카드). 그 밖에서는 비어 있다.
  var frontmatter: [MarkdownFrontmatter.Entry] = []
  /// 메시지 전체에서 수집한 참조형 링크 정의(최상위 표 칸과 목적지 미리보기에서도 공유).
  var references: [String: String] = [:]

  init(
    raw: String,
    isStreaming: Bool,
    openui: Bool,
    isKorean: Bool,
    fontSize: CGFloat = UIFont.preferredFont(forTextStyle: .body).pointSize,
    foreground: Color = .primary,
    ports: OpenUIPorts = OpenUIPorts(),
    @ViewBuilder prose: @escaping (String) -> Prose
  ) {
    self.raw = raw
    self.isStreaming = isStreaming
    self.openui = openui
    self.labels = OpenUILabels(korean: isKorean)
    self.fontSize = fontSize
    self.foreground = foreground
    self.ports = ports
    self.prose = prose
  }

  var body: some View {
    let destinations = MarkdownLinkClassifier.extractDestinations(from: raw, references: references, ports: ports)
    VStack(alignment: .leading, spacing: 8) {
      if !frontmatter.isEmpty {
        MarkdownFrontmatterView(entries: frontmatter, fontSize: fontSize, foreground: foreground)
      }
      content
      if !destinations.isEmpty {
        MarkdownLinkPreviewsView(destinations: destinations, ports: ports, labels: labels, fontSize: fontSize)
      }
    }
    .environment(\.openURL, OpenURLAction { url in
      if url.scheme == MarkdownFileRef.linkScheme {
        if let file = MarkdownFileRef.fromLink(url) { ports.openFile?(file) }
        return .handled
      }
      if let objId = MarkdownLinkClassifier.objectiveId(fromInternalURL: url) {
        let target = "objective:\(objId)"
        if ports.canOpen(target) {
          ports.open(target)
        }
        return .handled
      }
      return .systemAction
    })
  }

  @ViewBuilder
  private var content: some View {
    if let segments = OpenUIMessageSplitter.openUISegments(raw, openUI: openui) {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
          switch segment {
          case .prose(let text):
            prose(text)
          case .code(let language, let content, let closed):
            if language?.lowercased() == "mermaid", (!isStreaming || closed) {
              MermaidBlockView(source: content, labels: labels, fontSize: fontSize, foreground: foreground)
            } else {
              OpenUICodeBlockView(language: language, content: content, labels: labels, fontSize: fontSize, foreground: foreground)
            }
          case .openUI(let source, let closed):
            OpenUIBlockView(source: source, closed: closed, isStreaming: isStreaming, labels: labels, fontSize: fontSize, foreground: foreground, ports: ports)
          case .table(let table):
            MarkdownTableView(
              table: MarkdownBlockParser.resolveTableReferences(table, references),
              labels: labels,
              fontSize: fontSize,
              foreground: foreground,
              ports: ports
            )
          }
        }
      }
    } else {
      prose(raw)
    }
  }
}

/// OpenUI 블록 하나 — 대기·카드·대체 중 하나를 그린다.
struct OpenUIBlockView: View {
  let source: String
  let closed: Bool
  let isStreaming: Bool
  let labels: OpenUILabels
  let fontSize: CGFloat
  let foreground: Color
  var ports: OpenUIPorts = OpenUIPorts()
  @StateObject private var controller = OpenUIBlockController()

  var body: some View {
    switch OpenUIBlockJudge.judge(source: source, closed: closed, isStreaming: isStreaming) {
    case .pending:
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text(labels.pending).font(.system(size: fontSize * 0.82)).foregroundStyle(.secondary)
      }
      .padding(.vertical, 4)
      .accessibilityElement(children: .combine)
    case .card(let card, let omitted):
      VStack(alignment: .leading, spacing: 6) {
        OpenUICardView(card: card, labels: labels, fontSize: fontSize, foreground: foreground)
          // 흐르는 중에는 닫힌 블록도 누를 수 없다 — 확정된 메시지에서만 동작한다.
          .environment(\.openUIInteraction, OpenUIInteraction(isFinal: closed && !isStreaming, ports: ports))
          .environmentObject(controller)
        if omitted > 0 {
          OpenUISourceDisclosure(note: labels.omittedNote, source: source, labels: labels, fontSize: fontSize)
        }
      }
    case .unavailable(let reason):
      VStack(alignment: .leading, spacing: 6) {
        Label {
          VStack(alignment: .leading, spacing: 2) {
            Text(labels.unavailableTitle).font(.system(size: fontSize * 0.9, weight: .semibold))
            Text(labels.unavailableDetail(reason)).font(.system(size: fontSize * 0.82)).foregroundStyle(.secondary)
          }
        } icon: {
          Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
        }
        .foregroundStyle(foreground)
        OpenUISourceDisclosure(note: nil, source: source, labels: labels, fontSize: fontSize)
      }
      .padding(10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
  }
}

/// 생략 안내·대체 표시 아래의 접힌 원문.
private struct OpenUISourceDisclosure: View {
  let note: String?
  let source: String
  let labels: OpenUILabels
  let fontSize: CGFloat
  @State private var expanded = false

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let note {
        Text(note).font(.system(size: fontSize * 0.78)).foregroundStyle(.secondary)
      }
      DisclosureGroup(isExpanded: $expanded) {
        OpenUICodeBlockView(language: "openui-lang", content: source, labels: labels, fontSize: fontSize, foreground: .primary)
      } label: {
        Text(labels.showSource).font(.system(size: fontSize * 0.78, weight: .medium)).foregroundStyle(.secondary)
      }
      .tint(.secondary)
    }
  }
}

/// 일반 코드 펜스 상자 — 안의 글은 해석하지 않는다.
struct OpenUICodeBlockView: View {
  let language: String?
  let content: String
  let labels: OpenUILabels
  let fontSize: CGFloat
  let foreground: Color
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text(language?.isEmpty == false ? language! : labels.codeLabel)
          .font(.system(size: max(11, fontSize * 0.72), weight: .medium, design: .monospaced))
          .foregroundStyle(.secondary)
        Spacer(minLength: 8)
        OpenUICopyButton(text: content, labels: labels, fontSize: fontSize)
      }
      ScrollView(.horizontal, showsIndicators: true) {
        Text(MarkdownSyntaxHighlighter.highlight(content, language: language, isDark: colorScheme == .dark))
          .font(.system(size: max(12, fontSize * 0.86), design: .monospaced))
          .foregroundStyle(foreground)
          .textSelection(.enabled)
          .fixedSize(horizontal: true, vertical: false)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .padding(10)
    .background(Color(white: colorScheme == .dark ? 22/255 : 224/255), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}

private struct OpenUICopyButton: View {
  let text: String
  let labels: OpenUILabels
  let fontSize: CGFloat
  @State private var copied = false

  var body: some View {
    Button {
      UIPasteboard.general.string = text
      copied = true
    } label: {
      Text(copied ? labels.copied : labels.copy)
        .font(.system(size: max(11, fontSize * 0.72), weight: .medium))
        .foregroundStyle(.secondary)
    }
    .buttonStyle(.plain)
  }
}

enum OpenUIStyle {
  static let surface = Color.primary.opacity(0.05)
  static let stroke = Color.primary.opacity(0.12)
  /// Neutral control colour that follows the app's light/dark appearance instead of the system blue:
  /// near-black on light, near-white on dark. `controlInk` is the label on a filled control.
  static let control = Color.primary
  static let controlInk = Color(.systemBackground)

  static func color(_ tone: OpenUITone?) -> Color {
    switch tone {
    case .good: return .green
    case .warn: return .orange
    case .bad: return .red
    case .wait: return .blue
    case nil: return .secondary
    }
  }

  static func color(_ state: OpenUIStepState?) -> Color {
    switch state {
    case .done: return .green
    case .running: return .orange
    case .waiting: return .blue
    case .blocked: return .red
    case .todo, nil: return .secondary
    }
  }

  static func symbol(_ target: OpenUITargetKind) -> String {
    switch target {
    case .commodore: return "person.crop.circle"
    case .taskforce: return "person.3.fill"
    case .objective: return "target"
    case .mission: return "flag"
    case .link: return "globe"
    case .unknown: return "nosign"
    }
  }

  static func symbol(_ state: OpenUIStepState?) -> String {
    switch state {
    case .done: return "checkmark.circle.fill"
    case .running: return "circle.dotted.circle"
    case .waiting: return "pause.circle"
    case .blocked: return "xmark.octagon"
    case .todo, nil: return "circle"
    }
  }
}

struct OpenUICardView: View {
  let card: OpenUICard
  let labels: OpenUILabels
  let fontSize: CGFloat
  let foreground: Color

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: card.title).font(.system(size: fontSize, weight: .semibold))
        if let subtitle = card.subtitle {
          Text(verbatim: subtitle).font(.system(size: fontSize * 0.82)).foregroundStyle(.secondary)
        }
      }
      .accessibilityAddTraits(.isHeader)
      ForEach(Array(card.children.enumerated()), id: \.offset) { _, element in
        OpenUIElementView(element: element, labels: labels, fontSize: fontSize)
      }
    }
    .foregroundStyle(foreground)
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(OpenUIStyle.stroke, lineWidth: 0.5))
  }
}

struct OpenUIElementView: View {
  let element: OpenUIElement
  let labels: OpenUILabels
  let fontSize: CGFloat

  private var small: CGFloat { fontSize * 0.82 }

  var body: some View {
    switch element {
    case .stats(let items):
      HStack(alignment: .top, spacing: 8) {
        ForEach(Array(items.enumerated()), id: \.offset) { _, stat in
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: stat.label).font(.system(size: small)).foregroundStyle(.secondary).lineLimit(2)
            Text(verbatim: stat.value).font(.system(size: fontSize * 1.15, weight: .semibold)).foregroundStyle(stat.tone == nil ? Color.primary : OpenUIStyle.color(stat.tone))
            if let note = stat.note { Text(verbatim: note).font(.system(size: small * 0.92)).foregroundStyle(.secondary) }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(8)
          .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          .accessibilityElement(children: .combine)
        }
      }

    case .steps(let steps):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
          stateRow(label: step.label, state: step.state, note: step.note, leading: nil)
        }
      }

    case .timeline(let moments):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(moments.enumerated()), id: \.offset) { _, moment in
          stateRow(label: moment.label, state: moment.state, note: moment.note, leading: moment.time)
        }
      }

    case .progress(let label, let done, let total, let note):
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text(verbatim: label).font(.system(size: small, weight: .medium))
          Spacer()
          Text(verbatim: "\(OpenUIText.number(done))/\(OpenUIText.number(total))").font(.system(size: small)).monospacedDigit().foregroundStyle(.secondary)
        }
        ProgressView(value: done, total: total).tint(.accentColor)
        if let note { Text(verbatim: note).font(.system(size: small * 0.92)).foregroundStyle(.secondary) }
      }
      .accessibilityElement(children: .combine)

    case .callout(let text, let tone, let title):
      HStack(alignment: .top, spacing: 8) {
        RoundedRectangle(cornerRadius: 1.5).fill(OpenUIStyle.color(tone)).frame(width: 3)
        VStack(alignment: .leading, spacing: 2) {
          if let title { Text(verbatim: title).font(.system(size: small, weight: .semibold)) }
          Text(verbatim: text).font(.system(size: fontSize * 0.92)).fixedSize(horizontal: false, vertical: true)
        }
      }
      .accessibilityElement(children: .combine)

    case .facts(let facts):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: fact.label).font(.system(size: small)).foregroundStyle(.secondary).frame(minWidth: 64, alignment: .leading)
            Text(verbatim: fact.value).font(.system(size: small, weight: .medium, design: fact.copyable ? .monospaced : .default))
              .foregroundStyle(fact.tone == nil ? Color.primary : OpenUIStyle.color(fact.tone))
              .textSelection(.enabled)
            Spacer(minLength: 0)
            if fact.copyable { OpenUICopyButton(text: fact.value, labels: labels, fontSize: fontSize) }
          }
        }
      }

    case .table(let columns, let rows):
      OpenUITableView(columns: columns, rows: rows, labels: labels, fontSize: fontSize)

    case .bars(let barLabels, let values, let unit):
      let peak = max(values.map(abs).max() ?? 1, .leastNonzeroMagnitude)
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(zip(barLabels, values).enumerated()), id: \.offset) { _, pair in
          VStack(alignment: .leading, spacing: 2) {
            HStack {
              Text(verbatim: pair.0).font(.system(size: small))
              Spacer()
              Text(verbatim: OpenUIText.number(pair.1) + (unit.map { " \($0)" } ?? "")).font(.system(size: small)).monospacedDigit().foregroundStyle(.secondary)
            }
            GeometryReader { proxy in
              Capsule().fill(Color.accentColor.opacity(0.75)).frame(width: max(2, proxy.size.width * abs(pair.1) / peak))
            }
            .frame(height: 6)
          }
          .accessibilityElement(children: .combine)
        }
      }

    case .compare(let before, let after, let items):
      Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 6) {
        GridRow {
          Text(verbatim: "")
          Text(verbatim: before).font(.system(size: small, weight: .semibold)).foregroundStyle(.secondary)
          Text(verbatim: after).font(.system(size: small, weight: .semibold)).foregroundStyle(.secondary)
        }
        ForEach(Array(items.enumerated()), id: \.offset) { _, delta in
          GridRow {
            Text(verbatim: delta.label).font(.system(size: small))
            Text(verbatim: delta.before).font(.system(size: small)).foregroundStyle(.secondary)
            Text(verbatim: delta.after).font(.system(size: small, weight: .medium)).foregroundStyle(delta.tone == nil ? Color.primary : OpenUIStyle.color(delta.tone))
          }
        }
      }

    case .tags(let tags):
      OpenUIFlowLayout(spacing: 6) {
        ForEach(Array(tags.enumerated()), id: \.offset) { _, tag in
          Text(verbatim: tag.label)
            .font(.system(size: small * 0.95, weight: .medium))
            .foregroundStyle(tag.tone == nil ? Color.primary : OpenUIStyle.color(tag.tone))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(OpenUIStyle.color(tag.tone).opacity(0.14), in: Capsule())
        }
      }

    case .sparklines(let lines):
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
          HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
              Text(verbatim: line.label).font(.system(size: small))
              Text(verbatim: OpenUIText.number(line.values.last ?? 0) + (line.unit.map { " \($0)" } ?? ""))
                .font(.system(size: small, weight: .semibold)).monospacedDigit()
            }
            .frame(minWidth: 80, alignment: .leading)
            OpenUISparklineShape(values: line.values)
              .stroke(line.tone == nil ? Color.accentColor : OpenUIStyle.color(line.tone), style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))
              .frame(height: 26)
          }
          .accessibilityElement(children: .combine)
        }
      }

    case .breakdown(let label, let segments, let note):
      let total = segments.reduce(0) { $0 + $1.value }
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: label).font(.system(size: small, weight: .medium))
        GeometryReader { proxy in
          HStack(spacing: 1) {
            ForEach(Array(segments.enumerated()), id: \.offset) { index, segment in
              Rectangle()
                .fill(segment.tone == nil ? Color.accentColor.opacity(1 - Double(index) * 0.14) : OpenUIStyle.color(segment.tone))
                .frame(width: max(0, proxy.size.width * segment.value / total - 1))
            }
          }
        }
        .frame(height: 8)
        .clipShape(Capsule())
        OpenUIFlowLayout(spacing: 8) {
          ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
            Text(verbatim: "\(segment.label) \(OpenUIText.number(segment.value))").font(.system(size: small * 0.92)).foregroundStyle(.secondary)
          }
        }
        if let note { Text(verbatim: note).font(.system(size: small * 0.92)).foregroundStyle(.secondary) }
      }

    case .entities(let entities):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(entities.enumerated()), id: \.offset) { _, entity in
          OpenUIEntityRow(entity: entity, labels: labels, fontSize: fontSize)
        }
      }

    case .snippet(let label, let code, let kind):
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: label).font(.system(size: small, weight: .medium))
        OpenUICodeBlockView(language: kind?.rawValue, content: code, labels: labels, fontSize: fontSize, foreground: .primary)
      }

    case .actions(let buttons):
      OpenUIFlowLayout(spacing: 6) {
        ForEach(Array(buttons.enumerated()), id: \.offset) { _, button in
          OpenUIActionButton(button: button, labels: labels, fontSize: fontSize)
        }
      }

    case .form(let form):
      OpenUIFormView(form: form, labels: labels, fontSize: fontSize)

    case .checklist(let list):
      OpenUIChecklistView(list: list, labels: labels, fontSize: fontSize)

    case .tabs(let tabs):
      OpenUITabsView(tabs: tabs, labels: labels, fontSize: fontSize)

    case .collapsible(let label, let children, let open):
      OpenUICollapsibleView(label: label, children: children, initiallyOpen: open, labels: labels, fontSize: fontSize)
    }
  }

  private func stateRow(label: String, state: OpenUIStepState?, note: String?, leading: String?) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      if let leading {
        Text(verbatim: leading).font(.system(size: small * 0.92)).monospacedDigit().foregroundStyle(.secondary).frame(minWidth: 44, alignment: .leading)
      }
      Image(systemName: OpenUIStyle.symbol(state)).foregroundStyle(OpenUIStyle.color(state)).font(.system(size: small))
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: label).font(.system(size: small))
        if let note { Text(verbatim: note).font(.system(size: small * 0.9)).foregroundStyle(.secondary) }
      }
      Spacer(minLength: 4)
      if let state {
        Text(labels.state(state)).font(.system(size: small * 0.88, weight: .medium)).foregroundStyle(OpenUIStyle.color(state))
      }
    }
    .accessibilityElement(children: .combine)
  }
}

private struct OpenUITabsView: View {
  let tabs: [OpenUITab]
  let labels: OpenUILabels
  let fontSize: CGFloat
  @State private var selection = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Picker("", selection: $selection) {
        ForEach(Array(tabs.enumerated()), id: \.offset) { index, tab in
          Text(verbatim: tab.label).tag(index)
        }
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      .tint(OpenUIStyle.control)
      let index = min(selection, tabs.count - 1)
      ForEach(Array(tabs[index].children.enumerated()), id: \.offset) { _, child in
        OpenUIElementView(element: child, labels: labels, fontSize: fontSize)
      }
    }
  }
}

private struct OpenUICollapsibleView: View {
  let label: String
  let children: [OpenUIElement]
  let labels: OpenUILabels
  let fontSize: CGFloat
  @State private var expanded: Bool

  init(label: String, children: [OpenUIElement], initiallyOpen: Bool, labels: OpenUILabels, fontSize: CGFloat) {
    self.label = label
    self.children = children
    self.labels = labels
    self.fontSize = fontSize
    _expanded = State(initialValue: initiallyOpen)
  }

  var body: some View {
    DisclosureGroup(isExpanded: $expanded) {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(children.enumerated()), id: \.offset) { _, child in
          OpenUIElementView(element: child, labels: labels, fontSize: fontSize)
        }
      }
      .padding(.top, 6)
    } label: {
      Text(verbatim: label).font(.system(size: fontSize * 0.86, weight: .medium))
    }
  }
}

private struct OpenUISparklineShape: Shape {
  let values: [Double]

  func path(in rect: CGRect) -> Path {
    var path = Path()
    guard values.count >= 2, let low = values.min(), let high = values.max() else { return path }
    let span = high - low
    for (index, value) in values.enumerated() {
      let x = rect.minX + rect.width * CGFloat(index) / CGFloat(values.count - 1)
      let ratio = span > 0 ? (value - low) / span : 0.5
      let y = rect.maxY - rect.height * CGFloat(ratio)
      if index == 0 { path.move(to: CGPoint(x: x, y: y)) } else { path.addLine(to: CGPoint(x: x, y: y)) }
    }
    return path
  }
}

/// 태그·버튼처럼 짧은 항목을 줄바꿈하며 늘어놓는다.
private struct OpenUIFlowLayout: Layout {
  let spacing: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var row: CGFloat = 0
    var widest: CGFloat = 0
    for subview in subviews {
      let size = subview.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
      if x > 0, x + size.width > width {
        y += row + spacing
        x = 0
        row = 0
      }
      x += size.width + spacing
      row = max(row, size.height)
      widest = max(widest, x - spacing)
    }
    return CGSize(width: proposal.width ?? widest, height: y + row)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var x = bounds.minX
    var y = bounds.minY
    var row: CGFloat = 0
    for subview in subviews {
      let size = subview.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
      if x > bounds.minX, x + size.width > bounds.maxX {
        y += row + spacing
        x = bounds.minX
        row = 0
      }
      subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: min(size.width, bounds.width), height: size.height))
      x += size.width + spacing
      row = max(row, size.height)
    }
  }
}

// MARK: - 상호작용

/// 블록의 확정 여부와 포트. OpenUIBlockView가 카드에 주입한다.
struct OpenUIInteraction {
  var isFinal = false
  var ports = OpenUIPorts()
}

private struct OpenUIInteractionKey: EnvironmentKey {
  static var defaultValue: OpenUIInteraction { OpenUIInteraction() }
}

extension EnvironmentValues {
  var openUIInteraction: OpenUIInteraction {
    get { self[OpenUIInteractionKey.self] }
    set { self[OpenUIInteractionKey.self] = newValue }
  }
}

/// 누를 수 없는 대상(거부된 링크·이 화면에서 열 수 없는 내부 대상) — 웹의 openui-inert.
/// 새 이동 경로를 만들지 않는다. 동작 없는 비활성 단추로 두어 눈으로도 흐리게 보이고 VoiceOver도 “흐리게 표시됨”으로 읽는다.
private struct OpenUIInertLabel: View {
  let title: String
  let subtitle: String?
  var objectiveMode: String? = nil
  var objectiveReferenceId: String? = nil
  let labels: OpenUILabels
  let fontSize: CGFloat

  var body: some View {
    Button {} label: { content }
      .buttonStyle(.plain)
      .disabled(true)
      .accessibilityLabel(Text(verbatim: "\(title), \(labels.unavailable)"))
      .accessibilityHint(Text(verbatim: subtitle ?? ""))
  }

  private var content: some View {
    HStack(spacing: 8) {
      Image(systemName: "nosign").foregroundStyle(.secondary)
      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 6) {
          ObjectiveTitleView(
            title,
            mode: objectiveMode,
            referenceId: objectiveReferenceId,
            fontSize: fontSize * 0.82
          )
            .font(.system(size: fontSize * 0.82, weight: .semibold))
          Text(labels.unavailable).font(.system(size: fontSize * 0.72, weight: .medium)).foregroundStyle(.secondary)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(OpenUIStyle.surface, in: Capsule())
        }
        if let subtitle, !subtitle.isEmpty {
          Text(verbatim: subtitle).font(.system(size: fontSize * 0.75)).foregroundStyle(.secondary)
        }
      }
    }
    .padding(8)
    .foregroundStyle(.secondary)
    .opacity(0.6)
  }
}

/// 사령관·목표·임무·링크 카드. 열 수 있으면 누르면 열고, 아니면 웹처럼 “열 수 없음”으로 둔다.
private struct OpenUIEntityRow: View {
  let entity: OpenUIEntity
  let labels: OpenUILabels
  let fontSize: CGFloat
  @Environment(\.openUIInteraction) private var interaction
  @Environment(\.openURL) private var openURL
  @EnvironmentObject private var controller: OpenUIBlockController
  @State private var key = UUID().uuidString

  private var small: CGFloat { fontSize * 0.82 }

  /// 모델이 이름을 적지 않은 사령관·태스크포스 카드도 명부의 이름·부제·몽글로 그린다.
  private var entityPreview: OpenUICommodorePreview? {
    guard let id = entity.raw.split(separator: ":").last else { return nil }
    switch entity.target {
    case .commodore:
      return interaction.ports.resolveCommodore?(String(id))
    case .taskforce:
      return interaction.ports.resolveTaskforce?(String(id))
    default:
      return nil
    }
  }

  private var objectiveId: String? {
    guard entity.target == .objective else { return nil }
    let parts = entity.raw.split(separator: ":", maxSplits: 1)
    guard parts.count == 2 else { return nil }
    let id = String(parts[1]).trimmingCharacters(in: .whitespacesAndNewlines)
    return id.isEmpty ? nil : id
  }

  var body: some View {
    let kind = labels.targetLabel(entity.target)
    let preview = entityPreview
    let objId = objectiveId
    let objPreview = objId.flatMap { interaction.ports.resolveObjective?($0) }
    let title = entity.title ?? preview?.title ?? objPreview?.title ?? kind
    let subtitle = entity.subtitle ?? preview.flatMap { $0.subtitle.isEmpty ? nil : $0.subtitle } ?? objPreview?.subtitle
    if !OpenUIBlockController.canOpen(entity.raw, ports: interaction.ports) {
      OpenUIInertLabel(
        title: title,
        subtitle: subtitle,
        objectiveMode: objPreview?.executionMode,
        objectiveReferenceId: objId,
        labels: labels,
        fontSize: fontSize
      )
    } else {
      Button {
        controller.activate(.open(entity.raw), key: key, isFinal: interaction.isFinal, ports: interaction.ports) { openURL($0) }
      } label: {
        HStack(spacing: 8) {
          if let preview {
            if let members = preview.taskforceMemberIds, let book = preview.avatarBook {
              TaskForceAvatarStack(
                members: members,
                avatarBook: book,
                judging: [],
                size: preview.avatar.size
              )
            } else {
              MongleAvatarView(input: preview.avatar).accessibilityHidden(true)
            }
          } else {
            Image(systemName: OpenUIStyle.symbol(entity.target)).foregroundStyle(.secondary)
          }
          VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 6) {
              ObjectiveTitleView(
                title,
                mode: objPreview?.executionMode,
                referenceId: objId,
                fontSize: small
              )
                .font(.system(size: small, weight: .semibold)).foregroundStyle(.primary)
              if let badge = entity.badge {
                Text(verbatim: badge).font(.system(size: small * 0.88, weight: .medium))
                  .foregroundStyle(OpenUIStyle.color(entity.tone))
                  .padding(.horizontal, 6).padding(.vertical, 1)
                  .background(OpenUIStyle.color(entity.tone).opacity(0.14), in: Capsule())
              }
            }
            Text(verbatim: subtitle ?? kind).font(.system(size: small * 0.92)).foregroundStyle(.secondary)
          }
          Spacer(minLength: 4)
          HStack(spacing: 3) {
            if case .link(let host) = entity.target {
              Text(verbatim: host).font(.system(size: small * 0.88))
              Image(systemName: "arrow.up.right")
            } else {
              Text(labels.open).font(.system(size: small * 0.88))
              Image(systemName: "chevron.right")
            }
          }
          .font(.system(size: small * 0.88, weight: .medium))
          .foregroundStyle(OpenUIStyle.control)
        }
        .padding(8)
        .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!interaction.isFinal)
      .opacity(interaction.isFinal ? 1 : 0.6)
    }
  }
}

/// @ToAssistant 전송·초안, @OpenUrl 열기 단추.
private struct OpenUIActionButton: View {
  let button: OpenUIButton
  let labels: OpenUILabels
  let fontSize: CGFloat
  @Environment(\.openUIInteraction) private var interaction
  @Environment(\.openURL) private var openURL
  @EnvironmentObject private var controller: OpenUIBlockController
  @State private var key = UUID().uuidString

  private var action: OpenUIAction {
    switch button.effect {
    case .send(let message): return .send(message, max: 200)
    case .draft(let message): return .draft(message, max: 200)
    case .open(let raw, _): return .open(raw)
    }
  }

  var body: some View {
    if case .open(let raw, let target) = button.effect, !OpenUIBlockController.canOpen(raw, ports: interaction.ports) {
      OpenUIInertLabel(title: button.label, subtitle: target == .unknown ? nil : labels.targetLabel(target), labels: labels, fontSize: fontSize)
    } else {
      let done = controller.sentKey == key || controller.draftedKey == key
      let disabled = controller.isDisabled(action, isFinal: interaction.isFinal, ports: interaction.ports)
      Button {
        controller.activate(action, key: key, isFinal: interaction.isFinal, ports: interaction.ports) { openURL($0) }
      } label: {
        HStack(spacing: 5) {
          Image(systemName: done ? "checkmark" : glyph)
          Text(verbatim: button.label).font(.system(size: fontSize * 0.82, weight: .semibold))
          if case .open(_, .link(let host)) = button.effect {
            Text(verbatim: host).font(.system(size: fontSize * 0.72)).foregroundStyle(.secondary)
          }
        }
        .font(.system(size: fontSize * 0.78, weight: .semibold))
        .padding(.horizontal, 11).padding(.vertical, 7)
        .foregroundStyle(button.primary ? OpenUIStyle.controlInk : OpenUIStyle.control)
        .background(button.primary ? OpenUIStyle.control : OpenUIStyle.control.opacity(0.1), in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(disabled)
      // 보낸 단추는 체크로 남기고, 그 밖의 비활성은 흐리게 보인다(VoiceOver는 비활성 단추로 읽는다).
      .opacity(disabled && !done ? 0.45 : 1)
      .accessibilityHint(Text(verbatim: hint))
      .accessibilityAddTraits(done ? .isSelected : [])
    }
  }

  private var glyph: String {
    switch button.effect {
    case .send: return "paperplane"
    case .draft: return "square.and.pencil"
    case .open(_, .link): return "arrow.up.right"
    case .open: return "chevron.right"
    }
  }

  private var hint: String {
    switch button.effect {
    case .send(let message), .draft(let message): return message
    case .open(_, let target): return labels.targetLabel(target)
    }
  }
}

/// 폼·체크리스트 아래의 초안·제출 단추 줄(웹 openui-form-actions).
private struct OpenUISubmitRow: View {
  let message: String?
  let submit: String
  let fieldsDisabled: Bool
  let labels: OpenUILabels
  let fontSize: CGFloat
  @Environment(\.openUIInteraction) private var interaction
  @EnvironmentObject private var controller: OpenUIBlockController
  @State private var sendKey = UUID().uuidString
  @State private var draftKey = UUID().uuidString

  var body: some View {
    HStack(spacing: 8) {
      Spacer(minLength: 0)
      if interaction.ports.draft != nil {
        let drafted = controller.draftedKey == draftKey
        Button {
          if let message { controller.activate(.draft(message, max: 480), key: draftKey, isFinal: interaction.isFinal, ports: interaction.ports) { _ in } }
        } label: {
          Label(drafted ? labels.draftFilled : labels.fillDraft, systemImage: drafted ? "checkmark" : "square.and.pencil")
            .font(.system(size: fontSize * 0.78, weight: .semibold))
            .padding(.horizontal, 11).padding(.vertical, 7)
            .foregroundStyle(OpenUIStyle.control)
            .background(OpenUIStyle.control.opacity(0.1), in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!interaction.isFinal || message == nil)
        .opacity(!interaction.isFinal || message == nil ? 0.45 : 1)
      }
      let sent = controller.sentKey == sendKey
      Button {
        if let message { controller.activate(.send(message, max: 480), key: sendKey, isFinal: interaction.isFinal, ports: interaction.ports) { _ in } }
      } label: {
        Label {
          Text(verbatim: sent ? labels.sent : submit)
        } icon: {
          Image(systemName: sent ? "checkmark" : "paperplane")
        }
        .font(.system(size: fontSize * 0.78, weight: .semibold))
        .padding(.horizontal, 11).padding(.vertical, 7)
        .foregroundStyle(OpenUIStyle.controlInk)
        .background(OpenUIStyle.control, in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(fieldsDisabled || message == nil)
      .opacity((fieldsDisabled || message == nil) && !sent ? 0.45 : 1)
      .accessibilityHint(Text(verbatim: message ?? submit))
      .accessibilityAddTraits(sent ? .isSelected : [])
    }
  }
}

private struct OpenUIPreview: View {
  let label: String
  let text: String
  let fontSize: CGFloat

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: label).font(.system(size: fontSize * 0.72, weight: .medium)).foregroundStyle(.secondary)
      Text(verbatim: text).font(.system(size: fontSize * 0.82)).fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(8)
    .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

/// 몇 칸을 채워 한 문장을 만든다. 웹처럼 모든 칸이 차야 초안·제출이 켜진다(제출 최대 480자).
private struct OpenUIFormView: View {
  let form: OpenUIForm
  let labels: OpenUILabels
  let fontSize: CGFloat
  @Environment(\.openUIInteraction) private var interaction
  @EnvironmentObject private var controller: OpenUIBlockController
  @State private var values: [String: String]

  init(form: OpenUIForm, labels: OpenUILabels, fontSize: CGFloat) {
    self.form = form
    self.labels = labels
    self.fontSize = fontSize
    var initial: [String: String] = [:]
    for field in form.fields {
      switch field {
      case .input(let name, _, _): initial[name] = ""
      case .select(let name, _, let options): initial[name] = options.first ?? ""
      }
    }
    _values = State(initialValue: initial)
  }

  private var disabled: Bool { !interaction.isFinal || interaction.ports.send == nil || controller.sentKey != nil }
  private var complete: Bool {
    form.fields.allSatisfy { field in
      switch field {
      case .input(let name, _, _), .select(let name, _, _):
        return !(values[name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      }
    }
  }

  var body: some View {
    let draft = complete ? OpenUIText.composeDraft(template: form.template, values: values) : nil
    VStack(alignment: .leading, spacing: 8) {
      ForEach(Array(form.fields.enumerated()), id: \.offset) { _, field in
        switch field {
        case .input(let name, let label, let placeholder):
          VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: label).font(.system(size: fontSize * 0.78, weight: .medium)).foregroundStyle(.secondary)
            TextField(placeholder ?? "", text: binding(name))
              .font(.system(size: fontSize * 0.88))
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
              .submitLabel(.done)
              .padding(.horizontal, 8).padding(.vertical, 6)
              .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(OpenUIStyle.stroke, lineWidth: 1))
              .accessibilityLabel(Text(verbatim: label))
          }
        case .select(let name, let label, let options):
          HStack {
            Text(verbatim: label).font(.system(size: fontSize * 0.78, weight: .medium)).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Picker(selection: binding(name)) {
              ForEach(options, id: \.self) { option in Text(verbatim: option).tag(option) }
            } label: {
              Text(verbatim: label)
            }
            .pickerStyle(.menu)
            .tint(OpenUIStyle.control)
          }
        }
      }
      .disabled(disabled)
      if let draft {
        OpenUIPreview(label: labels.previewLabel, text: draft, fontSize: fontSize)
      }
      OpenUISubmitRow(message: draft, submit: form.submit, fieldsDisabled: disabled, labels: labels, fontSize: fontSize)
    }
  }

  /// 입력 칸은 웹 maxLength=80(UTF-16)과 같게 자른다.
  private func binding(_ name: String) -> Binding<String> {
    Binding(
      get: { values[name] ?? "" },
      set: { newValue in
        var clipped = ""
        var units = 0
        for ch in newValue {
          let size = String(ch).utf16.count
          if units + size > 80 { break }
          clipped.append(ch)
          units += size
        }
        values[name] = clipped
      }
    )
  }
}

/// 여러 항목을 골라 한 문장을 만든다. 하나 이상 골라야 초안·제출이 켜진다(제출 최대 480자).
private struct OpenUIChecklistView: View {
  let list: OpenUIChecklist
  let labels: OpenUILabels
  let fontSize: CGFloat
  @Environment(\.openUIInteraction) private var interaction
  @EnvironmentObject private var controller: OpenUIBlockController
  @State private var checked: [Bool]

  init(list: OpenUIChecklist, labels: OpenUILabels, fontSize: CGFloat) {
    self.list = list
    self.labels = labels
    self.fontSize = fontSize
    _checked = State(initialValue: list.items.map(\.checked))
  }

  private var disabled: Bool { !interaction.isFinal || interaction.ports.send == nil || controller.sentKey != nil }

  var body: some View {
    let selected = list.items.indices.filter { checked[$0] }.map { list.items[$0].selectedValue }
    let draft = OpenUIText.composeChecklistDraft(template: list.template, selected: selected)
    VStack(alignment: .leading, spacing: 8) {
      ForEach(Array(list.items.enumerated()), id: \.offset) { index, item in
        Button {
          checked[index].toggle()
        } label: {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: checked[index] ? "checkmark.square.fill" : "square")
              .foregroundStyle(checked[index] ? OpenUIStyle.control : Color.secondary)
            VStack(alignment: .leading, spacing: 1) {
              Text(verbatim: item.label).font(.system(size: fontSize * 0.86)).foregroundStyle(.primary)
              if let note = item.note { Text(verbatim: note).font(.system(size: fontSize * 0.75)).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityAddTraits(checked[index] ? .isSelected : [])
      }
      OpenUIPreview(label: labels.selectedCount(selected.count), text: draft ?? labels.selectOneHint, fontSize: fontSize)
      OpenUISubmitRow(message: draft, submit: list.submit, fieldsDisabled: disabled, labels: labels, fontSize: fontSize)
    }
  }
}


// MARK: - GFM 표

/// 웹 markdown styles(6272638ac styles.css:351~420)와 같은 표: 행마다 가는 구분선, 칸 오른쪽 여백, 0.93배 글자.
/// 열이 셋 이하면 폭을 나눠 긴 머리칸도 어절 단위로 줄을 바꾸고, 넷 이상이면 머리칸을 한 줄로 두고 표 안에서 가로로 스크롤한다.
struct MarkdownTableView: View {
  let table: MarkdownTable
  let labels: OpenUILabels
  let fontSize: CGFloat
  let foreground: Color
  var ports: OpenUIPorts = OpenUIPorts()

  private var cellSize: CGFloat { fontSize * 0.93 }
  private var columns: Int { min(table.header.count, MarkdownTable.maxRenderedColumns) }
  private var shownRows: ArraySlice<[String]> { table.rows.prefix(visibleRowLimit) }
  private var remainingRows: Int { max(0, table.rows.count - visibleRowLimit) }
  private var truncated: Bool { table.isTruncated }
  /// 넓은 표에서 칸이 줄을 바꾸기 시작하는 폭(글자 14개 폭, 최소 160pt).
  private var wrapCap: CGFloat { max(160, cellSize * 14) }

  /// 가로 스크롤 상태 — 가려진 쪽이 바뀔 때만 갱신한다(스크롤 픽셀마다 표를 다시 그리지 않는다).
  @State private var hiddenEdges = HorizontalTableOverflowEdges()
  @State private var visibleRowLimit: Int = MarkdownTable.initialPageRows
  @State private var scrollSpace = UUID()

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if columns <= 3 {
        narrowTable
      } else {
        ScrollView(.horizontal, showsIndicators: true) {
          wideTable
            .padding(.bottom, 2)
            // 보이는 창(스크롤 뷰 좌표계)을 표 좌표로 받아 양 끝에 가려진 내용이 있는지만 Bool로 낸다.
            .onGeometryChange(for: HorizontalTableOverflowEdges.self) { proxy in
              HorizontalTableOverflowEdges.measure(proxy: proxy, in: scrollSpace)
            } action: { edges in
              hiddenEdges = edges
            }
        }
        .coordinateSpace(.named(scrollSpace))
        // 더 볼 내용이 남은 쪽만 투명도로 흐린다(배경색과 무관한 mask).
        .mask { HorizontalTableEdgeFadeMask(edges: hiddenEdges, maxFadeWidth: 28) }
      }
      if remainingRows > 0 {
        HStack(spacing: 8) {
          Button(labels.tableShowMore(min(MarkdownTable.pageStepRows, remainingRows))) {
            visibleRowLimit = min(table.rows.count, visibleRowLimit + MarkdownTable.pageStepRows)
          }
          .font(.system(size: max(11, fontSize * 0.78), weight: .semibold))
          .buttonStyle(.bordered)
          .tint(.primary)
          .controlSize(.mini)

          if remainingRows > MarkdownTable.pageStepRows {
            Button(labels.tableShowAll) {
              visibleRowLimit = table.rows.count
            }
            .font(.system(size: max(11, fontSize * 0.78), weight: .medium))
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
          }
        }
        .padding(.top, 2)
      }
      if truncated {
        OpenUISourceDisclosure(note: labels.tableTruncated, source: table.source, labels: labels, fontSize: fontSize)
      }
    }
    .foregroundStyle(foreground)
    .accessibilityElement(children: .contain)
  }

  /// 3열 이하 — 칸마다 같은 폭, 머리칸과 칸 모두 줄바꿈.
  private var narrowTable: some View {
    VStack(alignment: .leading, spacing: 0) {
      row(table.header, header: true, fixedWidth: false)
      ForEach(Array(shownRows.enumerated()), id: \.offset) { _, cells in
        row(cells, header: false, fixedWidth: false)
      }
    }
  }

  private func row(_ cells: [String], header: Bool, fixedWidth: Bool) -> some View {
    VStack(spacing: 0) {
      HStack(alignment: .top, spacing: 0) {
        ForEach(0..<columns, id: \.self) { index in
          cell(index < cells.count ? cells[index] : "", column: index, header: header)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: frameAlignment(index))
        }
      }
      hairline
    }
  }

  /// 4열 이상 — 짧은 칸·머리칸은 실제 한 줄 폭을 그대로 쓰고(추정 폭이 모자라 줄이 꺾이지 않게),
  /// 상한보다 긴 칸만 상한 폭에서 줄을 바꾼다. 열 폭은 Grid가 열의 가장 넓은 칸에 맞춘다. 표 상자 안에서 가로 스크롤.
  private var wideTable: some View {
    // 추정 열 폭은 최소 폭으로만 쓴다 — 실제 글자가 더 넓으면 칸이 그만큼 넓어진다.
    let minWidths = MarkdownTableLayout.columnWidths(table, columns: columns, fontSize: cellSize)
    return Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
      GridRow {
        ForEach(0..<columns, id: \.self) { index in
          sizedCell(table.header[index], column: index, header: true, limit: wrapCap * 2, minWidth: minWidths[index])
            .gridColumnAlignment(gridAlignment(index))
        }
      }
      hairline.gridCellUnsizedAxes(.horizontal)
      ForEach(Array(shownRows.enumerated()), id: \.offset) { _, cells in
        GridRow {
          ForEach(0..<columns, id: \.self) { index in
            sizedCell(cells[index], column: index, header: false, limit: wrapCap, minWidth: minWidths[index])
          }
        }
        hairline.gridCellUnsizedAxes(.horizontal)
      }
    }
  }

  @ViewBuilder
  private func sizedCell(_ text: String, column: Int, header: Bool, limit: CGFloat, minWidth: CGFloat) -> some View {
    if MarkdownTableLayout.estimatedWidth(text, fontSize: cellSize) <= limit {
      // 한 줄로 실제 글자 폭만큼(최소 열 폭 이상) — 잘리지도 꺾이지도 않는다.
      cell(text, column: column, header: header)
        .fixedSize()
        .frame(minWidth: minWidth, alignment: frameAlignment(column))
    } else {
      cell(text, column: column, header: header)
        .frame(width: max(limit, minWidth), alignment: frameAlignment(column))
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private func cell(_ text: String, column: Int, header: Bool) -> some View {
    MarkdownInlineTextView(raw: text, ports: ports, fontSize: cellSize)
      .font(.system(size: cellSize, weight: header ? .medium : .regular))
      .multilineTextAlignment(textAlignment(column))
      .textSelection(.enabled)
      .padding(.vertical, cellSize * 0.5)
      .padding(.trailing, cellSize * 0.9)
  }

  private var hairline: some View {
    Rectangle().fill(Color.primary.opacity(0.12)).frame(height: 0.5)
  }

  private func alignment(_ column: Int) -> MarkdownTable.Alignment {
    column < table.alignments.count ? table.alignments[column] : .leading
  }

  private func frameAlignment(_ column: Int) -> Alignment {
    switch alignment(column) {
    case .leading: return .topLeading
    case .center: return .top
    case .trailing: return .topTrailing
    }
  }

  private func gridAlignment(_ column: Int) -> HorizontalAlignment {
    switch alignment(column) {
    case .leading: return .leading
    case .center: return .center
    case .trailing: return .trailing
    }
  }

  private func textAlignment(_ column: Int) -> TextAlignment {
    switch alignment(column) {
    case .leading: return .leading
    case .center: return .center
    case .trailing: return .trailing
    }
  }
}

/// 가로 스크롤 표의 가려진 가장자리 상태 — 일반 마크다운 표와 OpenUI 표가 같은 판정을 공유한다.
struct HorizontalTableOverflowEdges: Equatable {
  var leading = false
  var trailing = false

  var hasOverflow: Bool { leading || trailing }

  static func measure(proxy: GeometryProxy, in space: AnyHashable) -> HorizontalTableOverflowEdges {
    guard let viewport = proxy.bounds(of: .named(space)) else { return HorizontalTableOverflowEdges() }
    return HorizontalTableOverflowEdges(
      leading: viewport.minX > 1,
      trailing: proxy.size.width > viewport.maxX + 1
    )
  }

  func accessibilityAnnouncement(korean: Bool, isRTL: Bool = false) -> String? {
    guard hasOverflow else { return nil }
    let moreOnLeft = isRTL ? trailing : leading
    let moreOnRight = isRTL ? leading : trailing
    if moreOnLeft && moreOnRight {
      return korean
        ? "양쪽에 내용이 더 있습니다. 가로로 스크롤할 수 있습니다."
        : "More content on both sides. Scroll horizontally."
    }
    if moreOnRight {
      return korean
        ? "오른쪽에 내용이 더 있습니다. 가로로 스크롤할 수 있습니다."
        : "More content to the right. Scroll horizontally."
    }
    return korean
      ? "왼쪽에 내용이 더 있습니다. 가로로 스크롤할 수 있습니다."
      : "More content to the left. Scroll horizontally."
  }
}

private struct HorizontalTableEdgeFadeMask: View {
  let edges: HorizontalTableOverflowEdges
  var maxFadeWidth: CGFloat = 24

  var body: some View {
    GeometryReader { proxy in
      let fade = min(maxFadeWidth, proxy.size.width / 4)
      HStack(spacing: 0) {
        LinearGradient(
          colors: [Color.black.opacity(edges.leading ? 0 : 1), .black],
          startPoint: .leading,
          endPoint: .trailing
        )
        .frame(width: fade)
        Rectangle().fill(Color.black)
        LinearGradient(
          colors: [.black, Color.black.opacity(edges.trailing ? 0 : 1)],
          startPoint: .leading,
          endPoint: .trailing
        )
        .frame(width: fade)
      }
    }
    .animation(.easeOut(duration: 0.15), value: edges)
  }
}

private struct HorizontalTableEdgeShadeOverlay: View {
  let edges: HorizontalTableOverflowEdges
  var maxShadeWidth: CGFloat = 20

  var body: some View {
    GeometryReader { proxy in
      let shade = min(maxShadeWidth, proxy.size.width / 4)
      HStack(spacing: 0) {
        LinearGradient(
          colors: [Color.primary.opacity(edges.leading ? 0.10 : 0), .clear],
          startPoint: .leading,
          endPoint: .trailing
        )
        .frame(width: shade)
        Spacer(minLength: 0)
        LinearGradient(
          colors: [.clear, Color.primary.opacity(edges.trailing ? 0.10 : 0)],
          startPoint: .leading,
          endPoint: .trailing
        )
        .frame(width: shade)
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
    .animation(.easeOut(duration: 0.15), value: edges)
  }
}

/// OpenUI 표 — 가로로 넘칠 때만 가장자리 페이드·음영과 VoiceOver 안내를 제공한다.
private struct OpenUITableView: View {
  let columns: [String]
  let rows: [[String]]
  let labels: OpenUILabels
  let fontSize: CGFloat

  @Environment(\.layoutDirection) private var layoutDirection
  @State private var hiddenEdges = HorizontalTableOverflowEdges()
  @State private var scrollSpace = UUID()

  private var small: CGFloat { fontSize * 0.82 }

  private var overflowHint: String? {
    hiddenEdges.accessibilityAnnouncement(korean: labels.korean, isRTL: layoutDirection == .rightToLeft)
  }

  var body: some View {
    let hint = overflowHint
    let hasHeader = !columns.isEmpty
    ScrollView(.horizontal, showsIndicators: true) {
      Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
        if hasHeader {
          GridRow {
            ForEach(Array(columns.enumerated()), id: \.offset) { index, column in
              let cellHint = cellOverflowHint(index: index, count: columns.count, hint: hint)
              Text(verbatim: column)
                .font(.system(size: small, weight: .semibold))
                .foregroundStyle(.secondary)
                .accessibilityHint(cellHint.map { Text(verbatim: $0) } ?? Text(verbatim: ""))
            }
          }
          Divider()
            .gridCellUnsizedAxes(.horizontal)
        }
        ForEach(Array(rows.enumerated()), id: \.offset) { rowIndex, row in
          GridRow {
            ForEach(Array(row.enumerated()), id: \.offset) { colIndex, cell in
              let cellHint = (!hasHeader && rowIndex == 0)
                ? cellOverflowHint(index: colIndex, count: row.count, hint: hint)
                : nil
              Text(verbatim: cell)
                .font(.system(size: small))
                .accessibilityHint(cellHint.map { Text(verbatim: $0) } ?? Text(verbatim: ""))
            }
          }
        }
      }
      .padding(.bottom, hiddenEdges.hasOverflow ? 4 : 0)
      .onGeometryChange(for: HorizontalTableOverflowEdges.self) { proxy in
        HorizontalTableOverflowEdges.measure(proxy: proxy, in: scrollSpace)
      } action: { edges in
        hiddenEdges = edges
      }
    }
    .coordinateSpace(.named(scrollSpace))
    .mask { HorizontalTableEdgeFadeMask(edges: hiddenEdges) }
    .overlay { HorizontalTableEdgeShadeOverlay(edges: hiddenEdges) }
    .accessibilityElement(children: .contain)
    .accessibilityValue(hint.map { Text(verbatim: $0) } ?? Text(verbatim: ""))
    .accessibilityHint(hint.map { Text(verbatim: $0) } ?? Text(verbatim: ""))
  }

  private func cellOverflowHint(index: Int, count: Int, hint: String?) -> String? {
    guard let hint, count > 0 else { return nil }
    if index == 0 && hiddenEdges.trailing { return hint }
    if index == count - 1 && hiddenEdges.leading { return hint }
    return nil
  }
}

/// Renders inline Markdown with its `ObjectiveGlyph` immediately before any `objective:<uuid>` link
/// whose executionMode has one (direct via `ports.resolveObjective` or via `referenceModes`).
private struct MarkdownInlineTextView: View {
  let raw: String
  let ports: OpenUIPorts
  let fontSize: CGFloat

  @Environment(\.objectiveReferenceModes) private var referenceModes
  @Environment(\.displayScale) private var displayScale
  @State private var subscribedModes: [String: String?] = [:]
  @State private var subscriptions: [String: ObjectiveModeSubscriptionHolder] = [:]

  var body: some View {
    let parsed = parseAttributed()
    let objIds = parsed.objectiveIdsNeedingLookup
    composedText(from: parsed.attributed)
      .onAppear { syncSubscriptions(ids: objIds) }
      .onChange(of: objIds) { _, next in syncSubscriptions(ids: next) }
      .onDisappear { cancelSubscriptions() }
  }

  private func parseAttributed() -> (attributed: AttributedString?, objectiveIdsNeedingLookup: [String]) {
    guard raw.rangeOfCharacter(from: CharacterSet(charactersIn: "*_~`[]<&\\")) != nil
            || raw.contains("@") || raw.contains("www.") || raw.contains("http")
            || raw.lowercased().contains("objective:") else {
      return (nil, [])
    }
    guard var attributed = MarkdownInline.attributed(raw, ports: ports) else {
      return (nil, [])
    }
    var lookupIds: [String] = []
    var seen = Set<String>()
    for run in attributed.runs {
      if run.link?.scheme == MarkdownFileRef.linkScheme {
        attributed[run.range].underlineStyle = .single
        attributed[run.range].foregroundColor = .accentColor
      } else if let link = run.link,
                let objId = MarkdownLinkClassifier.objectiveId(fromInternalURL: link),
                ports.resolveObjective?(objId)?.executionMode == nil,
                seen.insert(objId).inserted {
        lookupIds.append(objId)
      }
    }
    return (attributed, lookupIds)
  }

  private func composedText(from attributed: AttributedString?) -> Text {
    guard let attributed else { return Text(verbatim: raw) }
    var hasObjectiveLink = false
    for run in attributed.runs {
      if let link = run.link, MarkdownLinkClassifier.objectiveId(fromInternalURL: link) != nil {
        hasObjectiveLink = true
        break
      }
    }
    guard hasObjectiveLink else { return Text(attributed) }

    var result = Text(verbatim: "")
    var lastLinkObjId: String? = nil
    for run in attributed.runs {
      let segment = AttributedString(attributed[run.range])
      if let link = run.link, let objId = MarkdownLinkClassifier.objectiveId(fromInternalURL: link) {
        if objId != lastLinkObjId {
          let mode = ports.resolveObjective?(objId)?.executionMode
            ?? (subscribedModes[objId] ?? referenceModes?.knownMode(for: objId))
          if let glyph = ObjectiveGlyph(mode: mode) {
            result = result + ObjectiveGlyphDrawing.inlineText(glyph, fontSize: fontSize, displayScale: displayScale)
          }
        }
        lastLinkObjId = objId
      } else {
        lastLinkObjId = nil
      }
      result = result + Text(segment)
    }
    return result
  }

  private func syncSubscriptions(ids: [String]) {
    let targetSet = Set(ids)
    for (id, holder) in subscriptions where !targetSet.contains(id) {
      holder.cancel()
      subscriptions.removeValue(forKey: id)
      subscribedModes.removeValue(forKey: id)
    }
    guard let store = referenceModes else { return }
    for id in ids where subscriptions[id] == nil {
      subscribedModes[id] = store.knownMode(for: id)
      let holder = ObjectiveModeSubscriptionHolder()
      holder.replace(
        store.subscribe(id) { nextMode in
          subscribedModes[id] = nextMode
        }
      )
      subscriptions[id] = holder
    }
  }

  private func cancelSubscriptions() {
    for holder in subscriptions.values { holder.cancel() }
    subscriptions.removeAll()
  }
}

/// 인라인 서식(굵게·기울임·취소선·코드·안전한 링크·목표 링크·파일 좌표, `<br>` 줄바꿈). 해석에 실패하면 글자 그대로 둔다.
enum MarkdownInlineText {
  private static let syntax = CharacterSet(charactersIn: "*_~`[]<&\\")

  static func text(_ raw: String, ports: OpenUIPorts = OpenUIPorts()) -> Text {
    guard raw.rangeOfCharacter(from: syntax) != nil || raw.contains("@") || raw.contains("www.") || raw.contains("http") || raw.lowercased().contains("objective:") else {
      return Text(verbatim: raw)
    }
    if var attributed = MarkdownInline.attributed(raw, ports: ports) {
      for run in attributed.runs where run.link?.scheme == MarkdownFileRef.linkScheme {
        attributed[run.range].underlineStyle = .single
        attributed[run.range].foregroundColor = .accentColor
      }
      return Text(attributed)
    }
    return Text(verbatim: raw)
  }
}

// MARK: - 공통 마크다운 본문

extension FleetMessageBodyView where Prose == MarkdownProseView {
  /// 사령관·지휘관·TF AI 본문의 공통 렌더러. 글은 MarkdownProseView가, 표·OpenUI·코드는 같은 래퍼가 그린다.
  init(raw: String, isStreaming: Bool, openui: Bool, isKorean: Bool, fontSize: CGFloat, foreground: Color = .primary, ports: OpenUIPorts = OpenUIPorts()) {
    // 스트리밍 도중에는 아직 확정되지 않은 경로를 열지 않는다.
    var ports = ports
    if isStreaming { ports.openFile = nil }
    let labels = OpenUILabels(korean: isKorean)
    // 맨 앞 머리말은 카드로 떼고, 참조형 링크 정의는 표·OpenUI로 나뉜 조각 모두에 넘긴다.
    let front = MarkdownFrontmatter.extract(raw)
    let body = front?.content ?? raw
    let references = MarkdownBlockParser.referenceDefinitions(in: body)
    self.init(raw: body, isStreaming: isStreaming, openui: openui, isKorean: isKorean, fontSize: fontSize, foreground: foreground, ports: ports) { prose in
      MarkdownProseView(
        markdown: prose,
        references: references,
        isStreaming: isStreaming,
        fontSize: fontSize,
        foreground: foreground,
        labels: labels,
        ports: ports
      )
    }
    self.frontmatter = front?.entries ?? []
    self.references = references
  }
}

/// 마크다운 글 한 덩어리(펜스·표 포함 가능). 블록 판정은 캐시한다.
struct MarkdownProseView: View {
  let markdown: String
  var references: [String: String] = [:]
  var isStreaming: Bool = false
  let fontSize: CGFloat
  let foreground: Color
  let labels: OpenUILabels
  var ports: OpenUIPorts = OpenUIPorts()

  var body: some View {
    MarkdownBlocksView(
      blocks: MarkdownBlockParser.parseCached(markdown, references: references, isStreaming: isStreaming),
      fontSize: fontSize,
      foreground: foreground,
      labels: labels,
      ports: ports
    )
  }
}

/// 머리말 카드 — 키·값을 두 열로 짧게 보여 준다(웹 dl.frontmatter).
struct MarkdownFrontmatterView: View {
  let entries: [MarkdownFrontmatter.Entry]
  let fontSize: CGFloat
  let foreground: Color

  var body: some View {
    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 4) {
      ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
        GridRow {
          Text(verbatim: entry.key).font(.system(size: fontSize * 0.82, weight: .medium)).foregroundStyle(foreground.opacity(0.7))
          Text(verbatim: entry.value).font(.system(size: fontSize * 0.86)).foregroundStyle(foreground)
            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

struct MarkdownBlocksView: View {
  let blocks: [MarkdownBlock]
  let fontSize: CGFloat
  let foreground: Color
  let labels: OpenUILabels
  var ports: OpenUIPorts = OpenUIPorts()

  var body: some View {
    VStack(alignment: .leading, spacing: fontSize * 0.55) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        switch block {
        case .paragraph(let text):
          inline(text, size: fontSize, weight: .regular)

        case .heading(let level, let text):
          let scales: [CGFloat] = [1.22, 1.12, 1.05, 1.0, 0.95, 0.9]
          inline(text, size: fontSize * scales[max(0, min(level, 6) - 1)], weight: .semibold)
            .opacity(level >= 6 ? 0.8 : 1)
            .accessibilityAddTraits(.isHeader)

        case .quote(let inner):
          HStack(alignment: .top, spacing: 8) {
            RoundedRectangle(cornerRadius: 1.5).fill(Color.accentColor.opacity(0.65)).frame(width: 3)
            MarkdownBlocksView(blocks: inner, fontSize: fontSize * 0.95, foreground: foreground.opacity(0.86), labels: labels, ports: ports)
          }
          .padding(.vertical, 2)

        case .list(let items):
          // 촘촘한 목록에서는 인접한 SwiftUI 링크의 탭 영역이 겹쳐 앞 항목을 열 수 없다.
          let spacing = ports.openFile == nil ? fontSize * 0.35 : max(9, fontSize * 0.55)
          VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
              let singleParagraph: String? = {
                if item.blocks.count == 1, case .paragraph(let text) = item.blocks[0] { return text }
                return nil
              }()
              HStack(alignment: singleParagraph != nil ? .firstTextBaseline : .top, spacing: 6) {
                if let done = item.task {
                  Image(systemName: done ? "checkmark.square" : "square")
                    .font(.system(size: fontSize * 0.9))
                    .foregroundStyle(foreground.opacity(0.7))
                    .accessibilityLabel(Text(done ? "✓" : "☐"))
                } else {
                  Text(verbatim: item.marker)
                    .font(.system(size: fontSize, weight: .medium))
                    .foregroundStyle(foreground.opacity(0.7))
                    .monospacedDigit()
                }
                if let singleParagraph {
                  inline(singleParagraph, size: fontSize, weight: .regular)
                } else if !item.blocks.isEmpty {
                  MarkdownBlocksView(blocks: item.blocks, fontSize: fontSize, foreground: foreground, labels: labels, ports: ports)
                }
              }
              .padding(.leading, CGFloat(item.depth) * fontSize * 1.1)
            }
          }

        case .code(let language, let content):
          OpenUICodeBlockView(language: language, content: content, labels: labels, fontSize: fontSize, foreground: foreground)

        case .mermaid(let source):
          MermaidBlockView(source: source, labels: labels, fontSize: fontSize, foreground: foreground)

        case .image(let alt, let source):
          MarkdownImageView(alt: alt, source: source, labels: labels, fontSize: fontSize, imageLoader: ports.imageLoader)

        case .rule:
          Rectangle().fill(foreground.opacity(0.18)).frame(height: 1).padding(.vertical, fontSize * 0.2)
            .accessibilityHidden(true)

        case .table(let table):
          MarkdownTableView(table: table, labels: labels, fontSize: fontSize, foreground: foreground, ports: ports)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func inline(_ text: String, size: CGFloat, weight: Font.Weight) -> some View {
    MarkdownInlineTextView(raw: text, ports: ports, fontSize: size)
      .font(.system(size: size, weight: weight))
      .lineSpacing(size * 0.25)
      .foregroundStyle(foreground)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
  }
}
