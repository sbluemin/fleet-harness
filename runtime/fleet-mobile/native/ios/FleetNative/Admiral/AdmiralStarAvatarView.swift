import SwiftUI

/// Four-point starlight silhouette matching Console's Admiral star motif without 3D shaders.
struct AdmiralFourPointStarShape: Shape {
  func path(in rect: CGRect) -> Path {
    let cx = rect.midX
    let cy = rect.midY
    let rx = rect.width * 0.5
    let ry = rect.height * 0.5
    let inner = 0.28
    var path = Path()
    path.move(to: CGPoint(x: cx, y: cy - ry))
    path.addQuadCurve(to: CGPoint(x: cx + rx, y: cy), control: CGPoint(x: cx + rx * inner, y: cy - ry * inner))
    path.addQuadCurve(to: CGPoint(x: cx, y: cy + ry), control: CGPoint(x: cx + rx * inner, y: cy + ry * inner))
    path.addQuadCurve(to: CGPoint(x: cx - rx, y: cy), control: CGPoint(x: cx - rx * inner, y: cy + ry * inner))
    path.addQuadCurve(to: CGPoint(x: cx, y: cy - ry), control: CGPoint(x: cx - rx * inner, y: cy - ry * inner))
    path.closeSubpath()
    return path
  }
}

/// 2D starlight fallback used when Metal is unavailable or before the first 3D frame arrives.
struct AdmiralStar2DFallbackView: View {
  let style: AdmiralStyle
  let starState: AdmiralStarState
  var attentionIsError: Bool = false
  var size: CGFloat = 44

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  @State private var pulse = false

  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }

  private var toneColor: Color {
    style.tone.color(for: colorScheme)
  }

  private var statusRingColor: Color {
    switch starState {
    case .idle:
      return toneColor.opacity(colorScheme == .dark ? 0.36 : 0.28)
    case .working:
      return FleetPalette.aurora
    case .complete:
      return FleetPalette.positive
    case .attention:
      return attentionIsError ? FleetPalette.coral : FleetPalette.warn
    }
  }

  private var shouldAnimate: Bool {
    !reduceMotion && (starState == .working || starState == .attention)
  }

  var body: some View {
    ZStack {
      Circle()
        .fill(
          RadialGradient(
            colors: [
              toneColor.opacity(colorScheme == .dark ? 0.34 : 0.22),
              toneColor.opacity(colorScheme == .dark ? 0.12 : 0.07),
            ],
            center: .center,
            startRadius: size * 0.06,
            endRadius: size * 0.56
          )
        )

      Circle()
        .strokeBorder(statusRingColor, lineWidth: starState == .idle ? 1.0 : 1.75)
        .scaleEffect(shouldAnimate && pulse ? 1.06 : 1.0)
        .opacity(shouldAnimate && pulse ? 0.72 : 1.0)

      AdmiralFourPointStarShape()
        .fill(
          LinearGradient(
            colors: [
              toneColor.opacity(1.0),
              colorScheme == .dark ? Color.white.opacity(0.92) : toneColor.opacity(0.82),
            ],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
          )
        )
        .frame(width: size * 0.52, height: size * 0.52)
        .shadow(color: toneColor.opacity(0.35), radius: size * 0.12, x: 0, y: 0)
        .scaleEffect(shouldAnimate && pulse ? 1.07 : 0.96)

      if starState != .idle {
        Circle()
          .fill(statusRingColor)
          .frame(width: max(8, size * 0.22), height: max(8, size * 0.22))
          .overlay(Circle().strokeBorder(FleetPalette.panel, lineWidth: 1.5))
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
          .offset(x: 1, y: 1)
      }
    }
    .frame(width: size, height: size)
    .onChange(of: shouldAnimate, initial: true) { _, active in
      if active {
        withAnimation(.easeInOut(duration: 1.25).repeatForever(autoreverses: true)) {
          pulse = true
        }
      } else {
        withAnimation(.easeOut(duration: 0.15)) {
          pulse = false
        }
      }
    }
    .accessibilityHidden(true)
  }
}

/// Native 3D Starlight Fairy Admiral avatar backed by the shared offscreen Metal renderer.
/// Respects `lightMotion` / Reduce Motion (crisp static 3D pose) and falls back to 2D if Metal is unavailable.
struct AdmiralStarAvatarView: View {
  let style: AdmiralStyle
  let starState: AdmiralStarState
  var activity: String? = nil
  var attentionIsError: Bool = false
  var size: CGFloat = 44
  var staticPreview: Bool = false

  @ObservedObject private var engine = AdmiralMetalEngine.shared
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion

  @State private var isVisible = false
  @State private var hasDrawnFirstFrame = false

  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }
  private var isReady: Bool { engine.state == .ready }

  private var renderSpec: Admiral3DRenderSpec {
    Admiral3DRenderSpec(
      style: style,
      state: starState,
      activity: starState == .working ? activity : nil,
      attentionIsError: attentionIsError,
      size: size,
      isLightBg: colorScheme == .light,
      frozen: reduceMotion || staticPreview
    )
  }

  var body: some View {
    ZStack {
      Color.clear

      if !isReady || !hasDrawnFirstFrame {
        AdmiralStar2DFallbackView(
          style: style,
          starState: starState,
          attentionIsError: attentionIsError,
          size: size
        )
      }

      if engine.state != .failed {
        Admiral3DAvatarCanvasView(
          spec: renderSpec,
          isActive: isVisible && scenePhase == .active,
          onFirstFrame: {
            if !hasDrawnFirstFrame {
              hasDrawnFirstFrame = true
            }
          }
        )
        .opacity(hasDrawnFirstFrame ? 1 : 0)
        .allowsHitTesting(false)
      }
    }
    .frame(width: size, height: size)
    .contentShape(Rectangle())
    .onAppear {
      isVisible = true
      engine.ensureCompiled()
    }
    .onDisappear {
      isVisible = false
    }
    .accessibilityHidden(true)
  }
}

/// Home screen top entry card placed above the Commodore list when `experiments.admiral` is enabled.
struct AdmiralHomeEntryCard: View {
  let style: AdmiralStyle
  let star: AdmiralStarStatus
  let run: AdmiralRunStatus
  let openAskCount: Int
  let isSelected: Bool
  let onOpen: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var strings: AdmiralStrings { AdmiralStrings() }
  private var attentionIsError: Bool {
    run.phase == .error || star.reason == "admiral_turn_error"
  }

  private var badgeText: String? {
    if star.state == .attention {
      let n = max(openAskCount, star.attentionCount)
      return n > 0 ? "\(n)" : "!"
    }
    if star.state == .working && star.activeTasks > 0 {
      return "\(star.activeTasks)"
    }
    if star.state == .complete {
      return strings.isKorean ? "새 보고" : "New"
    }
    return nil
  }

  private var badgeTint: Color {
    switch star.state {
    case .attention: return attentionIsError ? FleetPalette.coral : FleetPalette.warn
    case .working: return FleetPalette.aurora
    case .complete: return FleetPalette.positive
    case .idle: return style.tone.color(for: colorScheme)
    }
  }

  var body: some View {
    let subtitle = strings.starSubtitle(star: star, run: run)
    Button(action: onOpen) {
      HStack(spacing: 14) {
        AdmiralStarAvatarView(
          style: style,
          starState: star.state,
          activity: run.step,
          attentionIsError: attentionIsError,
          size: 50
        )

        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            Text(strings.admiralName)
              .fleetFont(.headline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)

            Text(strings.personalAgentBadge)
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(style.tone.color(for: colorScheme))
              .padding(.horizontal, 7)
              .padding(.vertical, 2)
              .background(style.tone.color(for: colorScheme).opacity(0.14), in: Capsule())
              .lineLimit(1)
          }

          Text(subtitle)
            .fleetFont(.subheadline)
            .foregroundStyle(star.state == .attention ? badgeTint : FleetPalette.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if let badgeText {
          Text(badgeText)
            .fleetFont(.caption1, weight: .bold)
            .foregroundStyle(star.state == .attention || star.state == .complete ? FleetPalette.inverse : badgeTint)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(
              star.state == .attention || star.state == .complete
                ? badgeTint
                : badgeTint.opacity(0.16),
              in: Capsule()
            )
            .lineLimit(1)
        }

        Image(systemName: "chevron.right")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(FleetPalette.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
      .background(
        isSelected ? MobileHomePalette.selectedRowFill : MobileHomePalette.elevatedSurface,
        in: RoundedRectangle(cornerRadius: 20, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 20, style: .continuous)
          .strokeBorder(
            star.state == .attention
              ? badgeTint.opacity(0.45)
              : style.tone.color(for: colorScheme).opacity(colorScheme == .dark ? 0.28 : 0.22),
            lineWidth: 1
          )
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(MobileHomePressScaleStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(strings.admiralName), \(subtitle)")
    .accessibilityHint(strings.isKorean ? "제독 대화를 엽니다" : "Opens Admiral conversation")
    .accessibilityIdentifier("mobileHomeAdmiralCard")
  }
}

/// Glass drawer top entry row placed above the Commodore list when `experiments.admiral` is enabled.
struct AdmiralDrawerEntryRow: View {
  let style: AdmiralStyle
  let star: AdmiralStarStatus
  let run: AdmiralRunStatus
  let isSelected: Bool
  let onOpen: () -> Void
  let onCloseDrawer: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var strings: AdmiralStrings { AdmiralStrings() }
  private var attentionIsError: Bool {
    run.phase == .error || star.reason == "admiral_turn_error"
  }

  private var stateTint: Color {
    switch star.state {
    case .attention: return attentionIsError ? FleetPalette.coral : FleetPalette.warn
    case .working: return FleetPalette.aurora
    case .complete: return FleetPalette.positive
    case .idle: return FleetPalette.secondary
    }
  }

  var body: some View {
    let subtitle = strings.sidebarSubtitle(for: star.state)
    Button(action: onOpen) {
      HStack(spacing: 12) {
        AdmiralStarAvatarView(
          style: style,
          starState: star.state,
          activity: run.step,
          attentionIsError: attentionIsError,
          size: 36
        )

        VStack(alignment: .leading, spacing: 2) {
          Text(strings.admiralName)
            .fleetFont(.body, weight: isSelected ? .bold : .semibold)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(1)

          Text(subtitle)
            .fleetFont(.caption1, weight: star.state == .attention ? .semibold : .regular)
            .foregroundStyle(stateTint)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if star.state == .attention && star.attentionCount > 0 {
          Text("\(star.attentionCount)")
            .fleetFont(.caption2, weight: .bold)
            .foregroundStyle(FleetPalette.inverse)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(stateTint, in: Capsule())
        } else if isSelected {
          Circle()
            .fill(FleetPalette.text)
            .frame(width: 6, height: 6)
            .accessibilityHidden(true)
        }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 10)
      .background(
        isSelected
          ? RoundedRectangle(cornerRadius: 14, style: .continuous).fill(MobileHomePalette.subtleFill)
          : RoundedRectangle(cornerRadius: 14, style: .continuous).fill(MobileHomePalette.subtleFill.opacity(0.45))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 0.75)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(MobileHomeRowPressStyle())
    .padding(.horizontal, 10)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(strings.admiralName), \(subtitle)")
    .accessibilityAction(.escape, onCloseDrawer)
    .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    .accessibilityIdentifier("mobileHomeDrawerAdmiralRow")
  }
}

/// Floating pill shown after drilling down from Admiral to a Commodore, TaskForce, or Objective.
struct AdmiralReturnPill: View {
  let style: AdmiralStyle
  let starState: AdmiralStarState
  let onReturn: () -> Void

  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    let strings = AdmiralStrings()
    Button(action: onReturn) {
      HStack(spacing: 7) {
        AdmiralStarAvatarView(style: style, starState: starState, size: 20)
        Text(strings.returnChip)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(.ultraThinMaterial, in: Capsule())
      .overlay(
        Capsule()
          .strokeBorder(style.tone.color(for: colorScheme).opacity(0.42), lineWidth: 1)
      )
      .shadow(color: MobileHomePalette.floatingShadow, radius: 10, x: 0, y: 3)
    }
    .buttonStyle(MobileHomePressScaleStyle())
    .accessibilityIdentifier("admiralReturnPill")
  }
}

/// Observes `AdmiralStore` locally so Home/Drawer/Root do not re-render on every Admiral live delta.
struct AdmiralHomeEntryCardHost: View {
  @ObservedObject var store: AdmiralStore
  let isSelected: Bool
  let onOpen: () -> Void

  var body: some View {
    AdmiralHomeEntryCard(
      style: store.style,
      star: store.star,
      run: store.run,
      openAskCount: store.openAskItems.count,
      isSelected: isSelected,
      onOpen: onOpen
    )
  }
}

struct AdmiralDrawerEntryRowHost: View {
  @ObservedObject var store: AdmiralStore
  let isSelected: Bool
  let onOpen: () -> Void
  let onCloseDrawer: () -> Void

  var body: some View {
    AdmiralDrawerEntryRow(
      style: store.style,
      star: store.star,
      run: store.run,
      isSelected: isSelected,
      onOpen: onOpen,
      onCloseDrawer: onCloseDrawer
    )
  }
}

struct AdmiralReturnPillHost: View {
  @ObservedObject var store: AdmiralStore
  let onReturn: () -> Void

  var body: some View {
    AdmiralReturnPill(
      style: store.style,
      starState: store.star.state,
      onReturn: onReturn
    )
  }
}

/// Renders a stacked `TaskForceAvatarStack` when the target is a TaskForce,
/// or a single `MongleAvatarView` when the target is a Commodore.
struct AdmiralTargetAvatarView: View {
  let commodoreId: String?
  let taskforceId: String?
  let taskforces: [AdmiralTaskforceInfo]
  let avatarBook: [String: MongleLook]
  var memberIdsFallback: [String] = []
  var state: String = "idle"
  var size: CGFloat = 26

  var body: some View {
    if let taskforceId, !taskforceId.isEmpty {
      let tf = taskforces.first { $0.taskforceId == taskforceId }
      let members = (tf?.memberCommodoreIds.isEmpty == false)
        ? (tf?.memberCommodoreIds ?? [])
        : memberIdsFallback
      TaskForceAvatarStack(
        members: members,
        avatarBook: avatarBook,
        judging: [],
        size: size
      )
    } else {
      MongleAvatarView(
        input: AdmiralProjections.mongleInput(
          commodoreId: commodoreId,
          taskforceId: nil,
          taskforces: taskforces,
          avatarBook: avatarBook,
          state: state,
          size: size
        )
      )
      .accessibilityHidden(true)
    }
  }
}
