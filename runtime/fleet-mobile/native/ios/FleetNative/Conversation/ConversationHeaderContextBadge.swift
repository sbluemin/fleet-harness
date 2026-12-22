import SwiftUI

/// The current session's context use, small enough to share one line with the Commodore's name.
/// Tapping the name opens the detail, whose context card explains the figure; before a first turn nothing shows.
struct ConversationHeaderContextBadge: View {
  let session: ConsoleSessionHandle
  let commodoreId: String

  @State private var usage: ProfileContextUsage?
  @Environment(\.scenePhase) private var scenePhase

  private var tint: Color {
    switch usage?.tone {
    case .critical: return FleetPalette.coral
    case .warning: return FleetPalette.warn
    default: return FleetPalette.aurora
    }
  }

  var body: some View {
    // The task needs a view that exists before the first figure arrives.
    HStack(spacing: 4) {
      if let usage {
        ZStack {
          Circle().stroke(FleetPalette.hairline, lineWidth: 2)
          Circle().trim(from: 0, to: min(1, max(0.02, usage.ratio)))
            .stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round))
            .rotationEffect(.degrees(-90))
        }
        .frame(width: 11, height: 11)
        Text("\(usage.percent)%")
          .fleetFont(.caption2, weight: .semibold)
          .monospacedDigit()
          .foregroundStyle(usage.tone == .normal ? FleetPalette.secondary : tint)
          .lineLimit(1)
      }
    }
    .fixedSize()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(usage.map { FleetAppLanguage.isKorean ? "컨텍스트 \($0.percent)%" : "Context \($0.percent)%" } ?? "")
    .accessibilityHidden(usage == nil)
    .accessibilityIdentifier("conversationContextBadge")
    .task(id: "\(session.sessionKey)|\(commodoreId)|\(scenePhase == .active)") { await watch() }
  }

  /// `commodore:run` carries the whole run status, so a finished turn moves the figure without another request.
  @MainActor
  private func watch() async {
    guard scenePhase == .active, session.isValid, session.accessGrade == .full else { return }
    let (reloads, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let stop = session.conversationEvents.subscribe(commodoreId) { event in
      switch event {
      case .opened: continuation.yield()
      case .data(let wire) where wire.op == "run": usage = wire.run?.context?.usage
      case .data(let wire) where wire.op == "state": continuation.yield()
      default: break
      }
    }
    defer { stop(); continuation.finish() }
    continuation.yield()
    for await _ in reloads {
      guard let body = try? JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId]),
            let response = try? await session.post(.commodoreState, body: body), response.status == 200,
            let view = try? ProfileJSONParser.parseCommodoreView(from: response.body), !Task.isCancelled else { continue }
      usage = view.run.context
    }
  }
}
