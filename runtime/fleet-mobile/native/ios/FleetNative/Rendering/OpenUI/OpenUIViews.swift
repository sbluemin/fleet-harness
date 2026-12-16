import SwiftUI
import UIKit

// OpenUI 네이티브 뷰 — 판정은 OpenUIParser.swift가 하고 여기서는 읽기 전용으로 그린다.
// 버튼·폼·체크리스트·엔티티는 내용과 제약만 보여 주며 전송·초안·링크 열기를 하지 않는다. 로컬 복사만 허용한다.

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
  let prose: (String) -> Prose

  init(
    raw: String,
    isStreaming: Bool,
    openui: Bool,
    isKorean: Bool,
    fontSize: CGFloat = UIFont.preferredFont(forTextStyle: .body).pointSize,
    foreground: Color = .primary,
    @ViewBuilder prose: @escaping (String) -> Prose
  ) {
    self.raw = raw
    self.isStreaming = isStreaming
    self.openui = openui
    self.labels = OpenUILabels(korean: isKorean)
    self.fontSize = fontSize
    self.foreground = foreground
    self.prose = prose
  }

  var body: some View {
    if let segments = OpenUIMessageSplitter.openUISegments(raw, openUI: openui) {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
          switch segment {
          case .prose(let text):
            prose(text)
          case .code(let language, let content, _):
            OpenUICodeBlockView(language: language, content: content, labels: labels, fontSize: fontSize, foreground: foreground)
          case .openUI(let source, let closed):
            OpenUIBlockView(source: source, closed: closed, isStreaming: isStreaming, labels: labels, fontSize: fontSize, foreground: foreground)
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
      ScrollView(.horizontal, showsIndicators: false) {
        Text(verbatim: content)
          .font(.system(size: max(12, fontSize * 0.86), design: .monospaced))
          .foregroundStyle(foreground)
          .textSelection(.enabled)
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
        RoundedRectangle(cornerRadius: 1.5).fill(tone == nil ? Color.accentColor : OpenUIStyle.color(tone)).frame(width: 3)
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
      ScrollView(.horizontal, showsIndicators: false) {
        Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
          if !columns.isEmpty {
            GridRow {
              ForEach(Array(columns.enumerated()), id: \.offset) { _, column in
                Text(verbatim: column).font(.system(size: small, weight: .semibold)).foregroundStyle(.secondary)
              }
            }
            Divider()
          }
          ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
            GridRow {
              ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                Text(verbatim: cell).font(.system(size: small))
              }
            }
          }
        }
      }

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
          HStack(spacing: 8) {
            Image(systemName: symbol(entity.target)).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 1) {
              Text(verbatim: entity.title ?? labels.targetLabel(entity.target)).font(.system(size: small, weight: .semibold))
              Text(verbatim: [labels.targetLabel(entity.target), entity.subtitle].compactMap { $0 }.filter { $0 != entity.title }.joined(separator: " · "))
                .font(.system(size: small * 0.92)).foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            if let badge = entity.badge {
              Text(verbatim: badge).font(.system(size: small * 0.9, weight: .medium))
                .foregroundStyle(OpenUIStyle.color(entity.tone))
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(OpenUIStyle.color(entity.tone).opacity(0.14), in: Capsule())
            }
          }
          .padding(8)
          .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          .accessibilityElement(children: .combine)
        }
        readOnlyNote
      }

    case .snippet(let label, let code, let kind):
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: label).font(.system(size: small, weight: .medium))
        OpenUICodeBlockView(language: kind?.rawValue, content: code, labels: labels, fontSize: fontSize, foreground: .primary)
      }

    case .actions(let buttons):
      VStack(alignment: .leading, spacing: 6) {
        OpenUIFlowLayout(spacing: 6) {
          ForEach(Array(buttons.enumerated()), id: \.offset) { _, button in
            VStack(alignment: .leading, spacing: 1) {
              Text(verbatim: button.label).font(.system(size: small, weight: .semibold))
              Text(verbatim: labels.effect(button.effect)).font(.system(size: small * 0.88)).foregroundStyle(.secondary).lineLimit(2)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(button.primary ? Color.accentColor : OpenUIStyle.stroke, lineWidth: 1))
            .accessibilityElement(children: .combine)
          }
        }
        readOnlyNote
      }

    case .form(let form):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(form.fields.enumerated()), id: \.offset) { _, field in
          switch field {
          case .input(_, let label, let placeholder):
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: label).font(.system(size: small, weight: .medium))
              Text(verbatim: placeholder ?? " ").font(.system(size: small)).foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(6)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(OpenUIStyle.stroke, lineWidth: 1))
            }
          case .select(_, let label, let options):
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: label).font(.system(size: small, weight: .medium))
              Text(verbatim: "\(labels.options): \(options.joined(separator: " · "))").font(.system(size: small)).foregroundStyle(.secondary)
            }
          }
        }
        submitLine(template: form.template, submit: form.submit)
      }
      .accessibilityElement(children: .combine)

    case .checklist(let list):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(list.items.enumerated()), id: \.offset) { _, item in
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: item.checked ? "checkmark.square" : "square").foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 1) {
              Text(verbatim: item.label).font(.system(size: small))
              if let note = item.note { Text(verbatim: note).font(.system(size: small * 0.9)).foregroundStyle(.secondary) }
            }
          }
        }
        submitLine(template: list.template, submit: list.submit)
      }
      .accessibilityElement(children: .combine)

    case .tabs(let tabs):
      OpenUITabsView(tabs: tabs, labels: labels, fontSize: fontSize)

    case .collapsible(let label, let children, let open):
      OpenUICollapsibleView(label: label, children: children, initiallyOpen: open, labels: labels, fontSize: fontSize)
    }
  }

  private var readOnlyNote: some View {
    Text(labels.readOnlyNote).font(.system(size: small * 0.88)).foregroundStyle(.tertiary)
  }

  private func submitLine(template: String, submit: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: "\(labels.templatePrefix): \(template)").font(.system(size: small * 0.92)).foregroundStyle(.secondary)
      Text(verbatim: "\(labels.submitPrefix): \(submit)").font(.system(size: small * 0.92, weight: .medium)).foregroundStyle(.secondary)
      readOnlyNote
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

  private func symbol(_ target: OpenUITargetKind) -> String {
    switch target {
    case .commodore: return "person.crop.circle"
    case .objective: return "target"
    case .mission: return "checklist"
    case .link: return "link"
    case .unknown: return "questionmark.circle"
    }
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
