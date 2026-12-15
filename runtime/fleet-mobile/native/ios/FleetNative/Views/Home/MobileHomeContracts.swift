import SwiftUI
import UIKit

// MARK: - Scope & Data Contracts

/// Separates home navigation state per console and account.
/// Intentionally excludes transient session tokens so refreshes do not reset user state.
struct MobileHomeScopeKey: Hashable, Sendable {
  let activeConsoleId: String
  let accountKey: String

  init(activeConsoleId: String, accountKey: String = "default") {
    self.activeConsoleId = activeConsoleId
    self.accountKey = accountKey
  }
}

enum MobileHomeConnectionStatus: String, Equatable, Sendable {
  case connected
  case connecting
  case reconnecting
  case disconnected
  case error

  var koreanLabel: String {
    let ko = FleetAppLanguage.isKorean
    switch self {
    case .connected: return ko ? "연결됨" : "Connected"
    case .connecting: return ko ? "연결 중" : "Connecting"
    case .reconnecting: return ko ? "재연결 중" : "Reconnecting"
    case .disconnected: return ko ? "연결 끊김" : "Disconnected"
    case .error: return ko ? "연결 오류" : "Connection error"
    }
  }

  var dotColor: Color {
    switch self {
    case .connected:
      return Color(red: 0.16, green: 0.68, blue: 0.38)
    case .connecting, .reconnecting:
      return Color(red: 0.65, green: 0.45, blue: 0.08)
    case .disconnected, .error:
      return Color(red: 0.85, green: 0.24, blue: 0.24)
    }
  }
}

struct MobileHomeConsoleInfo: Equatable, Sendable {
  let id: String
  let label: String
  let status: MobileHomeConnectionStatus
  let accessGrade: ConsoleAccessGrade?
  let lastUpdatedAt: Date?

  init(
    id: String,
    label: String,
    status: MobileHomeConnectionStatus,
    accessGrade: ConsoleAccessGrade? = nil,
    lastUpdatedAt: Date? = nil
  ) {
    self.id = id
    self.label = label
    self.status = status
    self.accessGrade = accessGrade
    self.lastUpdatedAt = lastUpdatedAt
  }

  var displayLabel: String {
    let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty { return trimmed }
    return FleetAppLanguage.isKorean ? "Fleet 콘솔" : "Fleet Console"
  }

  var monogram: String {
    let trimmed = displayLabel
    guard let first = trimmed.first else { return "F" }
    return String(first).uppercased()
  }
}

enum MobileHomeAccessibilityTarget: Hashable, Sendable {
  case menuButton
  case flowButton
  case searchButton
  case moreSearch
  case tab(MobileHomeTab)
  case commodoreRow(String)
  case returnCard
  case conversationHeader
  case conversationMenuButton
  case drawerHeader
  case drawerRosterPrompt
  case drawerCommodore(String)
  case attentionSummary
  case attentionSeeAll
}

/// Pure focus-restoration state machine. Defers restoration until modal/transition
/// occlusion actually clears and invalidates stale targets on re-open, tab switch, or scope change.
struct MobileHomeFocusCoordinator: Equatable, Sendable {
  private(set) var returnTarget: MobileHomeAccessibilityTarget? = nil
  private(set) var pendingTarget: MobileHomeAccessibilityTarget? = nil
  private(set) var generation: UInt64 = 0

  mutating func captureReturnTarget(
    _ target: MobileHomeAccessibilityTarget,
    preserveExisting: Bool = false
  ) {
    cancelPending()
    if preserveExisting, returnTarget != nil { return }
    returnTarget = target
  }

  mutating func queueReturn(fallback: MobileHomeAccessibilityTarget) {
    generation &+= 1
    pendingTarget = returnTarget ?? fallback
  }

  mutating func cancelPending(clearReturnTarget: Bool = false) {
    generation &+= 1
    pendingTarget = nil
    if clearReturnTarget {
      returnTarget = nil
    }
  }

  mutating func consumeIfReady(isOccluded: Bool) -> MobileHomeAccessibilityTarget? {
    guard !isOccluded, let target = pendingTarget else { return nil }
    pendingTarget = nil
    returnTarget = nil
    return target
  }
}

extension EnvironmentValues {
  @Entry var mobileHomeAccessibilityOccluded = false
  @Entry var attentionFocusedAskId: String? = nil
}

enum MobileHomeTab: String, CaseIterable, Hashable, Sendable, Identifiable {
  case home
  case conversation
  case more

  var id: String { rawValue }

  var koreanTitle: String {
    let ko = FleetAppLanguage.isKorean
    switch self {
    case .home: return ko ? "홈" : "Home"
    case .conversation: return ko ? "대화" : "Chat"
    case .more: return ko ? "더보기" : "More"
    }
  }

  var symbolName: String {
    switch self {
    case .home: return "house"
    case .conversation: return "bubble.left"
    case .more: return "square.grid.2x2"
    }
  }

  var activeSymbolName: String {
    switch self {
    case .home: return "house.fill"
    case .conversation: return "bubble.left.fill"
    case .more: return "square.grid.2x2.fill"
    }
  }
}

// MARK: - Motion & Split Layout Geometry

enum MobileHomeMotionSpec {
  static let drawerDuration: TimeInterval = 0.24
  static let pushDuration: TimeInterval = 0.26
  static let popDuration: TimeInterval = 0.23
  static let reducedFadeDuration: TimeInterval = 0.06
  static let edgeGuardWidth: CGFloat = 32
  static let drawerMaxWidth: CGFloat = 388
  static let drawerTrailingMargin: CGFloat = 28
  static let drawerCornerRadius: CGFloat = 24
  static let dragActivationDistance: CGFloat = 10
  static let horizontalDominanceRatio: CGFloat = 1.35
  static let flickVelocityThreshold: CGFloat = 420

  static func drawerWidth(for containerWidth: CGFloat) -> CGFloat {
    let available = max(0, containerWidth - drawerTrailingMargin)
    return min(available, drawerMaxWidth)
  }

  /// Cubic-out ease matching `cubic-bezier(0.22, 1, 0.36, 1)` for mid-flight interpolation.
  static func easeOutCubic(_ t: CGFloat) -> CGFloat {
    let clamped = min(1, max(0, t))
    let inv = 1 - clamped
    return 1 - inv * inv * inv
  }

  static func settleDuration(
    base: TimeInterval,
    remainingFraction: CGFloat,
    velocityPointsPerSecond: CGFloat = 0,
    totalDistancePoints: CGFloat = 320,
    reducedMotion: Bool
  ) -> TimeInterval {
    if reducedMotion { return reducedFadeDuration }
    let clampedFraction = min(1, max(0.15, Double(remainingFraction)))
    let distanceScaled = base * (0.45 + 0.55 * clampedFraction)
    let speed = abs(velocityPointsPerSecond)
    guard speed > 120, totalDistancePoints > 0 else {
      return max(0.10, distanceScaled)
    }
    let remainingPoints = Double(max(1, remainingFraction * totalDistancePoints))
    let velocityDuration = remainingPoints / Double(speed)
    return min(distanceScaled, max(0.10, velocityDuration * 1.15))
  }
}

/// Mirrors `resolveMobileSplitWidth` in `mobile-fold-layout.ts`.
enum MobileSplitLayout {
  static let minWidth: CGFloat = 640
  static let minHeight: CGFloat = 480
  static let listRatio: CGFloat = 0.32
  static let minListWidth: CGFloat = 240
  static let maxListWidth: CGFloat = 380
  static let minContentWidth: CGFloat = 360

  static func resolveListWidth(for safeSize: CGSize) -> CGFloat? {
    let width = safeSize.width
    let height = safeSize.height
    guard width.isFinite, height.isFinite else { return nil }
    guard width >= minWidth, height >= minHeight else { return nil }
    let maxByContent = width - minContentWidth
    guard maxByContent >= minListWidth else { return nil }
    let preferred = (width * listRatio).rounded()
    return min(maxListWidth, maxByContent, max(minListWidth, preferred))
  }
}

// MARK: - Adaptive Palette & Haptics

enum MobileHomePalette {
  static let canvas = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.06, green: 0.065, blue: 0.075, alpha: 1)
      : UIColor.white
  })

  static let elevatedSurface = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.11, green: 0.115, blue: 0.13, alpha: 1)
      : UIColor.white
  })

  static let subtleFill = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.07)
      : UIColor(white: 0.0, alpha: 0.04)
  })

  static let selectedRowFill = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.09)
      : UIColor(red: 0.955, green: 0.958, blue: 0.968, alpha: 1)
  })

  static let hairline = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.12)
      : UIColor(white: 0.0, alpha: 0.09)
  })

  static let strongHairline = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 1.0, alpha: 0.18)
      : UIColor(white: 0.0, alpha: 0.14)
  })

  static let monogramBadge = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.34, green: 0.38, blue: 0.62, alpha: 1)
      : UIColor(red: 0.28, green: 0.31, blue: 0.50, alpha: 1)
  })

  static let chatBadgeBackground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.13, green: 0.28, blue: 0.21, alpha: 1)
      : UIColor(red: 0.89, green: 0.95, blue: 0.91, alpha: 1)
  })

  static let chatBadgeForeground = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.55, green: 0.88, blue: 0.68, alpha: 1)
      : UIColor(red: 0.14, green: 0.44, blue: 0.28, alpha: 1)
  })

  static let scrim = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 0.0, alpha: 0.46)
      : UIColor(white: 0.0, alpha: 0.20)
  })

  static let floatingShadow = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 0.0, alpha: 0.40)
      : UIColor(white: 0.0, alpha: 0.06)
  })
}

@MainActor
enum MobileHomeHaptics {
  static func selection() {
    let generator = UISelectionFeedbackGenerator()
    generator.selectionChanged()
  }

  static func lightImpact() {
    let generator = UIImpactFeedbackGenerator(style: .light)
    generator.impactOccurred()
  }
}

// MARK: - Formatting Helpers

enum MobileHomeFormatting {
  private static let timeFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "ko_KR")
    formatter.dateFormat = "a h:mm"
    return formatter
  }()

  private static let enTimeFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US")
    formatter.dateFormat = "h:mm a"
    return formatter
  }()

  private static let shortDateFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "ko_KR")
    formatter.dateFormat = "M월 d일"
    return formatter
  }()

  private static let enShortDateFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US")
    formatter.dateFormat = "MMM d"
    return formatter
  }()

  static func previewText(for commodore: CommodoreSummary) -> String {
    if let raw = commodore.last?.text.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
      return raw.replacingOccurrences(of: "\n", with: " ")
    }
    return FleetAppLanguage.isKorean ? "아직 대화가 없습니다" : "No messages yet"
  }

  static func relativeTimestamp(milliseconds: Double, now: Date = Date()) -> String {
    let ko = FleetAppLanguage.isKorean
    let date = Date(timeIntervalSince1970: milliseconds / 1000.0)
    let calendar = Calendar.current
    if calendar.isDateInToday(date) {
      return (ko ? timeFormatter : enTimeFormatter).string(from: date)
    }
    if calendar.isDateInYesterday(date) {
      return ko ? "어제" : "Yesterday"
    }
    let delta = now.timeIntervalSince(date)
    if delta < 0 {
      return (ko ? timeFormatter : enTimeFormatter).string(from: date)
    }
    return (ko ? shortDateFormatter : enShortDateFormatter).string(from: date)
  }

  static func toneColor(_ tone: CommodoreSummary.StatusTone) -> Color {
    switch tone {
    case .active: return Color(red: 0.16, green: 0.68, blue: 0.38)
    case .working: return Color(red: 0.15, green: 0.48, blue: 0.92)
    case .warning: return Color(red: 0.85, green: 0.52, blue: 0.08)
    case .error: return Color(red: 0.86, green: 0.24, blue: 0.24)
    case .inactive: return Color.secondary
    }
  }
}
