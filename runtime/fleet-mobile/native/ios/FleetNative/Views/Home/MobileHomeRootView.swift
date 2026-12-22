import Combine
import QuartzCore
import SwiftUI

// MARK: - Display-Synced Real Progress Driver

private final class DisplayLinkProxy: NSObject {
  weak var owner: MobileHomeMotionDriver?

  @objc func step(_ link: CADisplayLink) {
    MainActor.assumeIsolated {
      owner?.tick(timestamp: link.timestamp)
    }
  }
}

private struct MotionTrack {
  var progress: CGFloat = 0
  var from: CGFloat = 0
  var to: CGFloat = 0
  var startTime: CFTimeInterval = 0
  var duration: TimeInterval = 0
  var isAnimating: Bool = false

  mutating func setInteractive(_ value: CGFloat) {
    let clamped = min(1, max(0, value))
    progress = clamped
    from = clamped
    to = clamped
    duration = 0
    isAnimating = false
  }

  mutating func snap(to value: CGFloat) {
    setInteractive(value)
  }

  mutating func start(
    to target: CGFloat,
    duration: TimeInterval,
    now: CFTimeInterval
  ) -> Bool {
    let clampedTarget = min(1, max(0, target))
    if isAnimating && abs(to - clampedTarget) < 0.001 {
      return false
    }
    if !isAnimating && abs(progress - clampedTarget) < 0.001 {
      progress = clampedTarget
      to = clampedTarget
      from = clampedTarget
      return false
    }
    if duration <= 0.001 {
      snap(to: clampedTarget)
      return false
    }
    from = progress
    to = clampedTarget
    startTime = now
    self.duration = duration
    isAnimating = true
    return true
  }

  mutating func advance(now: CFTimeInterval) -> Bool {
    guard isAnimating else { return false }
    let elapsed = max(0, now - startTime)
    if elapsed >= duration {
      progress = to
      from = to
      duration = 0
      isAnimating = false
      return false
    }
    let eased = MobileHomeMotionSpec.easeOutCubic(CGFloat(elapsed / duration))
    progress = from + (to - from) * eased
    return true
  }
}

/// Drives drawer and conversation transitions with a single real frame-by-frame progress value.
/// Prevents SwiftUI `withAnimation` premature view unmounts and guarantees exact mid-flight re-grab.
@MainActor
@Observable
private final class MobileHomeMotionDriver {
  private(set) var drawerVisible = false
  private(set) var drawerFullyOpen = false
  private(set) var drawerProgress: CGFloat = 0 {
    didSet {
      if (oldValue > 0) != (drawerProgress > 0) {
        drawerVisible = drawerProgress > 0
      }
      if (oldValue == 1) != (drawerProgress == 1) {
        drawerFullyOpen = drawerProgress == 1
      }
    }
  }
  // The shell observes only the zero crossing, not every interactive frame.
  private(set) var hasConversationProgress = false
  private(set) var conversationProgress: CGFloat = 0 {
    didSet {
      if (oldValue > 0) != (conversationProgress > 0) {
        hasConversationProgress = conversationProgress > 0
      }
    }
  }

  @ObservationIgnored private var drawer = MotionTrack()
  @ObservationIgnored private var conversation = MotionTrack()
  @ObservationIgnored nonisolated(unsafe) private var displayLink: CADisplayLink? = nil
  @ObservationIgnored private var proxy: DisplayLinkProxy? = nil

  deinit {
    displayLink?.invalidate()
    displayLink = nil
  }

  func setDrawerInteractive(_ value: CGFloat) {
    drawer.setInteractive(value)
    drawerProgress = drawer.progress
    stopDisplayLinkIfIdle()
  }

  func setConversationInteractive(_ value: CGFloat) {
    conversation.setInteractive(value)
    conversationProgress = conversation.progress
    stopDisplayLinkIfIdle()
  }

  func snapDrawer(to value: CGFloat) {
    drawer.snap(to: value)
    drawerProgress = drawer.progress
    stopDisplayLinkIfIdle()
  }

  func snapConversation(to value: CGFloat) {
    conversation.snap(to: value)
    conversationProgress = conversation.progress
    stopDisplayLinkIfIdle()
  }

  func animateDrawer(
    to target: CGFloat,
    velocity: CGFloat = 0,
    drawerWidth: CGFloat,
    reducedMotion: Bool
  ) {
    let remaining = abs(target - drawer.progress)
    let duration = MobileHomeMotionSpec.settleDuration(
      base: MobileHomeMotionSpec.drawerDuration,
      remainingFraction: remaining,
      velocityPointsPerSecond: velocity,
      totalDistancePoints: max(1, drawerWidth),
      reducedMotion: reducedMotion
    )
    if drawer.start(to: target, duration: duration, now: CACurrentMediaTime()) {
      ensureDisplayLinkRunning()
    } else {
      drawerProgress = drawer.progress
      stopDisplayLinkIfIdle()
    }
  }

  func animateConversation(
    to target: CGFloat,
    baseDuration: TimeInterval,
    velocity: CGFloat = 0,
    containerWidth: CGFloat,
    reducedMotion: Bool
  ) {
    let remaining = abs(target - conversation.progress)
    let duration = MobileHomeMotionSpec.settleDuration(
      base: baseDuration,
      remainingFraction: remaining,
      velocityPointsPerSecond: velocity,
      totalDistancePoints: max(1, containerWidth),
      reducedMotion: reducedMotion
    )
    if conversation.start(to: target, duration: duration, now: CACurrentMediaTime()) {
      ensureDisplayLinkRunning()
    } else {
      conversationProgress = conversation.progress
      stopDisplayLinkIfIdle()
    }
  }

  func tick(timestamp: CFTimeInterval) {
    let now = timestamp > 0 ? timestamp : CACurrentMediaTime()
    let drawerRunning = drawer.advance(now: now)
    let convRunning = conversation.advance(now: now)
    if drawerProgress != drawer.progress {
      drawerProgress = drawer.progress
    }
    if conversationProgress != conversation.progress {
      conversationProgress = conversation.progress
    }
    if !drawerRunning && !convRunning {
      stopDisplayLinkIfIdle()
    }
  }

  private func ensureDisplayLinkRunning() {
    if let displayLink {
      displayLink.isPaused = false
      return
    }
    let linkProxy = DisplayLinkProxy()
    linkProxy.owner = self
    let link = CADisplayLink(target: linkProxy, selector: #selector(DisplayLinkProxy.step(_:)))
    let maximum = Float(UIScreen.main.maximumFramesPerSecond)
    link.preferredFrameRateRange = CAFrameRateRange(minimum: min(60, maximum), maximum: maximum, preferred: maximum)
    link.add(to: .main, forMode: .common)
    proxy = linkProxy
    displayLink = link
  }

  private func stopDisplayLinkIfIdle() {
    guard !drawer.isAnimating && !conversation.isAnimating else { return }
    // One link per home lifetime. A paused link produces no idle callbacks and
    // the first pop need not register a new display source on the main run loop.
    displayLink?.isPaused = true
  }
}

private struct DrawerMotionLayer<Panel: View>: View {
  let motion: MobileHomeMotionDriver
  let width: CGFloat
  let reduceMotion: Bool
  let allowPlayback: Bool
  let close: () -> Void
  @ViewBuilder let panel: Panel

  var body: some View {
    let progress = motion.drawerProgress
    let isParkedHidden = progress <= 0.001
    ZStack(alignment: .leading) {
      if !isParkedHidden {
        MobileHomePalette.scrim
          .ignoresSafeArea()
          .onTapGesture(perform: close)
          .accessibilityHidden(true)
          .opacity(Double(progress))
      }
      panel
        .environment(\.drawerPlaybackReady, allowPlayback && MobileHomeDrawerAvatarVisibility.isHorizontallyReady(
          progress: progress, drawerWidth: width, reduceMotion: reduceMotion
        ))
        .frame(width: width)
        // In Reduce Motion, fade in place while visible, but park off-screen when
        // completely hidden (opacity 0) so mounted UIKit/Metal subviews never overlap
        // home or conversation hit-testing / accessibility frames.
        .offset(x: reduceMotion ? (isParkedHidden ? -width : 0) : -width * (1 - progress))
        .opacity(reduceMotion ? progress : 1)
    }
  }
}

/// The parent supplies built pages, not builders. Only these transforms observe
/// each conversation tick; a pop need not call the roster or message builders again.
private struct HomePagePair<Home: View, Conversation: View>: View {
  let motion: MobileHomeMotionDriver
  let width: CGFloat
  let reduceMotion: Bool
  let presented: Bool
  @ViewBuilder let home: Home
  @ViewBuilder let conversation: Conversation

  @Environment(\.mobileHomeAccessibilityOccluded) private var parentOccluded

  var body: some View {
    let progress = motion.conversationProgress
    let hideHome = parentOccluded || presented
    let hideConversation = parentOccluded || !presented
    let conversationParkedHidden = !presented && progress <= 0.001
    ZStack {
      home
        .offset(x: reduceMotion ? 0 : -width * 0.22 * progress)
        .clipped()
        .allowsHitTesting(!presented)
        .environment(\.mobileHomeAccessibilityOccluded, hideHome)
        .accessibilityElement(children: hideHome ? .ignore : .contain)
        .accessibilityHidden(hideHome)
      conversation
        // In Reduce Motion, fade in place when presented, but park off-screen when
        // completely hidden so mounted conversation views never occlude home hit-testing.
        .offset(x: reduceMotion ? (conversationParkedHidden ? width : 0) : width * (1 - progress))
        // Full bleed: the transcript runs behind the status bar, so this page keeps
        // the top safe area while the side and bottom edges stay clipped.
        .mask { Rectangle().ignoresSafeArea(.container, edges: .top) }
        .opacity(presented ? (reduceMotion ? progress : 1) : 0)
        .allowsHitTesting(presented)
        .environment(\.mobileHomeAccessibilityOccluded, hideConversation)
        .accessibilityElement(children: hideConversation ? .ignore : .contain)
        .accessibilityHidden(hideConversation)
    }
  }
}

/// Reading the tab here, instead of at the root, leaves the supplied roster and
/// the hidden drawer untouched on return and when reopening the same owner.
private struct PhoneNavigation<Feed: View, More: View, Conversation: View>: View {
  let store: MobileHomeStateStore
  let motion: MobileHomeMotionDriver
  let width: CGFloat
  let reduceMotion: Bool
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let onPresentationChange: (Bool) -> Void
  let onConversationHidden: () -> Void
  let onTab: (MobileHomeTab) -> Void
  @State private var keyboardCoversTabs = false
  @ViewBuilder let feed: Feed
  @ViewBuilder let more: () -> More
  @ViewBuilder let conversation: (Bool) -> Conversation

  var body: some View {
    let presented = store.isConversationPresented
    let mounted = presented || motion.hasConversationProgress
    VStack(spacing: 0) {
      HomePagePair(
        motion: motion,
        width: width,
        reduceMotion: reduceMotion,
        presented: mounted
      ) {
        if store.activeTab == .more { more() } else { feed }
      } conversation: {
        conversation(mounted)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)

      if !keyboardCoversTabs {
        MobileHomeBottomTabBar(
          activeTab: store.activeTab,
          accessibilityFocus: accessibilityFocus,
          onSelect: onTab,
          underConversation: presented
        )
        .transition(.identity)
      }
    }
    .background {
      // Compare the same pane with and without keyboard avoidance. Only the
      // probe ignores the keyboard; the composer keeps its normal safe area.
      GeometryReader { viewport in
        GeometryReader { full in
          // Match the legacy 100-unit cutoff, excluding accessory-only insets.
          let covered = viewport.size.width > 0 && viewport.size.height > 0
            && full.size.width == viewport.size.width
            && full.size.height - viewport.size.height >= 100
          Color.clear.onChange(of: covered, initial: true) { _, value in
            keyboardCoversTabs = value
          }
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
      }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
    .onChange(of: presented) { _, value in onPresentationChange(value) }
    .onChange(of: mounted) { _, isMounted in
      if !isMounted { onConversationHidden() }
    }
  }
}

private enum DragAxisLock {
  case undecided
  case horizontal
  case vertical
}

private enum ActiveHorizontalGesture {
  case none
  case drawer
  case conversationBack
}

// MARK: - Root Home View

/// Native iOS Home shell supporting single-pane phone and two-pane split layouts,
/// interruptible left glass drawer, iOS edge-swipe conversation back, and real search.
struct MobileHomeRootView<Avatar: View, ConversationContent: View>: View {
  let scopeKey: MobileHomeScopeKey
  let session: ConsoleSessionHandle
  let console: MobileHomeConsoleInfo
  let commodores: [CommodoreSummary]
  let isLoading: Bool
  let isRefreshing: Bool
  let errorMessage: String?
  let isRosterVerified: Bool
  let openConsoleManager: () -> Void
  let onRefresh: @MainActor () async -> Void
  let avatarBook: [String: MongleLook]
  let attentionStore: AttentionStore?
  @ObservedObject var taskForce: TaskForceConnection
  let admiralStore: AdmiralStore?
  let admiralEnabled: Bool
  let onOpenObjective: ((_ commodoreId: String, _ objectiveId: String) -> Void)?
  let morePorts: MoreHomePorts?
  let settingsHomeBridge: SettingsHomeBridge?
  let settingsCallbackVersion: UInt64
  let avatar: (CommodoreSummary) -> Avatar
  let conversationContent: (_ consoleId: String, _ commodoreId: String, _ onBack: @escaping () -> Void, _ request: Binding<OwnerConversationRequest?>) -> ConversationContent

  @State private var store: MobileHomeStateStore
  private let objectiveStore: ObjectiveBrowserStore?
  @ObservedObject private var objectiveRouter: ObjectiveOverlayRouter
  private var archiveSearchAssembler: ArchiveSearchHomeAssembler?
  @StateObject private var homeObjectivesStore = MobileHomeObjectivesStore()
  @StateObject private var moreCoordinator = MoreCoordinator(
    initialInput: MoreInputSnapshot(scope: MoreSessionScope(consoleId: "", accountKey: "", sessionGeneration: 0)),
    callbacks: MoreHostCallbacks(onNavigate: { _ in })
  )
  @State private var moreSessionGeneration: UInt64 = 1
  @State private var lastMoreSessionKey: String = ""
  @State private var moreRegistrationVersion: UInt64 = 1
  @State private var lastMoreRegistrationSignature: MoreRegistrationSignature? = nil
  @State private var moreReturnDestination: MoreReturnDestination? = nil
  @State private var observedArchiveBadgeCount: Int = 0
  @State private var objectivesRetryNonce: UInt64 = 0
  @State private var projectionCache = AttentionProjectionCache()
  @State private var handoffVisible = false
  @State private var objectiveWriteInProgress = false
  @State private var failedDecision: AttentionSelection?
  @State private var attentionItems: [AttentionItemState] = []
  @State private var attentionAccess: AttentionAccess? = nil
  @State private var hasObservedAttentionSnapshot = false
  @State private var hasIndexedAttention = false
  @State private var attentionExpiryTick: Int64 = 0
  @State private var bannerState = AttentionBannerState()
  @State private var bannerPresentation: AttentionBannerPresentation? = nil
  /// Stable reference for the objective detail's way back to its owner; never replaced, only re-armed.
  @State private var objectiveOwnerPort = ObjectiveOwnerPort()
  @State private var motion = MobileHomeMotionDriver()
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.openLocalPalette) private var openLocalPalette
  @Environment(\.moreWindowFocused) private var moreWindowFocused

  // Pre-keyboard safe area size used for split layout decisions.
  @State private var safeWindowSize: CGSize = .zero

  // Shared horizontal drag arbitration & system cancellation recovery state.
  @GestureState private var isHorizontalGestureActive = false
  @State private var dragAxis: DragAxisLock = .undecided
  @State private var activeGesture: ActiveHorizontalGesture = .none
  @State private var dragStartProgress: CGFloat = 0

  // Accessibility focus continuity across drawer, conversation, search, and split transitions.
  @AccessibilityFocusState private var accessibilityFocus: MobileHomeAccessibilityTarget?
  @State private var focusCoordinator = MobileHomeFocusCoordinator()
  @State private var searchDismissing = false
  @State private var isArchiveSearchPresented = false
  @State private var createRequest: MobileHomeCreateRequest? = nil
  @State private var isCreateSheetVisible = false
  @State private var manageRoute: CommodoreManageRoute? = nil
  @State private var pendingTheaterCommodoreId: String? = nil
  @State private var pendingCreatedCommodoreId: String? = nil
  @State private var pendingCreatedTaskForceId: String? = nil
  @State private var isAdmiralOpen = false
  @State private var returnToAdmiral = false

  init(
    scopeKey: MobileHomeScopeKey,
    session: ConsoleSessionHandle,
    console: MobileHomeConsoleInfo,
    commodores: [CommodoreSummary],
    isLoading: Bool = false,
    isRefreshing: Bool = false,
    errorMessage: String? = nil,
    isRosterVerified: Bool = true,
    store: MobileHomeStateStore? = nil,
    avatarBook: [String: MongleLook] = [:],
    objectiveStore: ObjectiveBrowserStore? = nil,
    objectiveRouter: ObjectiveOverlayRouter? = nil,
    archiveSearchAssembler: ArchiveSearchHomeAssembler? = nil,
    attentionStore: AttentionStore? = nil,
    morePorts: MoreHomePorts? = nil,
    taskForce: TaskForceConnection,
    admiralStore: AdmiralStore? = nil,
    admiralEnabled: Bool = false,
    onOpenObjective: ((_ commodoreId: String, _ objectiveId: String) -> Void)? = nil,
    settingsHomeBridge: SettingsHomeBridge? = nil,
    settingsCallbackVersion: UInt64 = 0,
    openConsoleManager: @escaping () -> Void,
    onRefresh: @escaping @MainActor () async -> Void,
    @ViewBuilder avatar: @escaping (CommodoreSummary) -> Avatar,
    @ViewBuilder conversationContent: @escaping (_ consoleId: String, _ commodoreId: String, _ onBack: @escaping () -> Void, _ request: Binding<OwnerConversationRequest?>) -> ConversationContent
  ) {
    self.scopeKey = scopeKey
    self.session = session
    self.console = console
    self.commodores = commodores
    self.isLoading = isLoading
    self.isRefreshing = isRefreshing
    self.errorMessage = errorMessage
    self.isRosterVerified = isRosterVerified
    self.avatarBook = avatarBook
    self.attentionStore = attentionStore
    self.objectiveStore = objectiveStore
    self.morePorts = morePorts
    self.taskForce = taskForce
    self.admiralStore = admiralStore
    self.admiralEnabled = admiralEnabled
    self.onOpenObjective = onOpenObjective
    self.settingsHomeBridge = settingsHomeBridge
    self.settingsCallbackVersion = settingsCallbackVersion
    self.openConsoleManager = openConsoleManager
    self.onRefresh = onRefresh
    self.avatar = avatar
    self.conversationContent = conversationContent
    _store = State(initialValue: store ?? MobileHomeStateStore(initialScope: scopeKey))
    _objectiveRouter = ObservedObject(wrappedValue: objectiveRouter ?? ObjectiveOverlayRouter())
    self.archiveSearchAssembler = archiveSearchAssembler
    _attentionItems = State(initialValue: attentionStore?.items ?? [])
    _attentionAccess = State(initialValue: attentionStore?.access)
  }

  private var isHomeObjectivesVisible: Bool {
    guard isScopeAligned, scenePhase == .active else { return false }
    if attentionStore != nil && isRosterVerified && session.accessGrade == .full { return true }
    guard activeTaskForceVisit == nil else { return false }
    if isSplit {
      return effectiveSnapshot.activeTab == .home
        || effectiveSnapshot.activeTab == .more
        || store.isAttentionListOpen
    }
    return (!store.isConversationPresented
      && (effectiveSnapshot.activeTab == .home || effectiveSnapshot.activeTab == .more))
      || store.isAttentionListOpen
  }

  private var attentionItemsPublisher: AnyPublisher<[AttentionItemState], Never> {
    attentionStore?.$items.removeDuplicates().eraseToAnyPublisher() ?? Just([]).eraseToAnyPublisher()
  }

  private var attentionAccessPublisher: AnyPublisher<AttentionAccess?, Never> {
    attentionStore?.$access.removeDuplicates().eraseToAnyPublisher() ?? Just(nil).eraseToAnyPublisher()
  }

  private var hasLiveAttention: Bool {
    guard let attentionStore, let scope = attentionStore.scope else { return false }
    return isScopeAligned && isRosterVerified && session.isValid && attentionStore.isSessionValid &&
      session.accessGrade == .full && attentionStore.access == .full && session.conversationEvents.isReady &&
      scope.consoleId == session.activeConsoleId && scope.accountKey == session.accountKey &&
      scope.sessionKey == session.sessionKey
  }

  private var attentionOwners: [String: String] {
    Dictionary(grouping: loadedHomeObjectives.filter { board in
      commodores.contains { $0.id == board.commodoreId }
    }, by: \.id).compactMapValues { $0.count == 1 ? $0.first?.commodoreId : nil }
  }

  private func makeAttentionProjection(nowMs: Int64) -> AttentionProjection {
    let live = hasLiveAttention && scenePhase == .active
    return projectionCache.projection(
      items: live ? attentionItems.filter { $0.selection.scope == attentionStore?.scope } : [],
      objectives: live ? loadedHomeObjectives : [],
      commodores: live ? commodores : [],
      handoffs: live ? session.remoteControl.handoffs : [],
      now: nowMs,
      english: !AttentionStrings.current.isKorean
    )
  }

  /// Named only while this login is live, so an ended session never claims that the computer is in use.
  private var remoteControlNames: RemoteControlNames {
    let boards = homeObjectivesStore.remoteControlBoards.isEmpty
      ? loadedHomeObjectives.map(\.remoteControlBoard)
      : homeObjectivesStore.remoteControlBoards
    return RemoteControlNames(commodores: commodores, boards: boards)
  }

  private var computerUsers: [String]? {
    let use = session.remoteControl.computerUse
    guard use.isActive, isScopeAligned, session.isValid else { return nil }
    return remoteControlNames.users(of: use)
  }

  private var remoteControlContext: RemoteControlViewContext? {
    guard isScopeAligned, session.isValid else { return nil }
    return RemoteControlViewContext(
      store: session.remoteControl,
      names: remoteControlNames,
      isFullAccess: session.accessGrade == .full
    )
  }

  private struct MonitoringRefresh: Equatable {
    let active: Bool
    let roster: Date?
  }

  var attentionPorts: AttentionPorts? {
    let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
    return makeAttentionPorts(projection: makeAttentionProjection(nowMs: nowMs))
  }

  private func makeAttentionPorts(projection: AttentionProjection) -> AttentionPorts? {
    guard hasLiveAttention, scenePhase == .active else { return nil }
    return AttentionPorts(
      rows: projection.rows,
      openList: { openAttentionListFromMore() },
      openRow: { row in
        guard let latest = projection.rows.first(where: { $0.id == row.id && $0.destination == row.destination }) else {
          return
        }
        handleAttentionRow(latest)
      },
      decide: { selection, decision in
        submitAttentionDecision(selection, decision)
      }
    )
  }

  private struct HomeObjectivesLoadKey: Equatable {
    let visible: Bool
    let verified: Bool
    let activeConsoleId: String
    let accountKey: String
    let sessionKey: String
    let accessGrade: ConsoleAccessGrade
    let commodoreIds: [String]
    let rosterRefreshing: Bool
    let rosterError: String?
    let retryNonce: UInt64
  }

  private var homeObjectivesLoadKey: HomeObjectivesLoadKey {
    HomeObjectivesLoadKey(
      visible: isHomeObjectivesVisible,
      verified: isRosterVerified,
      activeConsoleId: session.activeConsoleId,
      accountKey: session.accountKey,
      sessionKey: session.sessionKey,
      accessGrade: session.accessGrade,
      commodoreIds: commodores.map(\.commodoreId),
      rosterRefreshing: isRefreshing,
      rosterError: errorMessage,
      retryNonce: objectivesRetryNonce
    )
  }

  private var homeObjectivesFeedKey: String {
    [
      isHomeObjectivesVisible ? "1" : "0",
      session.sessionKey,
      commodores.map(\.commodoreId).joined(separator: ","),
    ].joined(separator: "|")
  }

  private var loadedHomeObjectives: [MobileHomeActiveObjective] {
    if case .loaded(let items) = homeObjectivesStore.state { return items }
    return []
  }

  private var splitListWidth: CGFloat? {
    MobileSplitLayout.resolveListWidth(for: safeWindowSize)
  }

  private var isSplit: Bool {
    splitListWidth != nil
  }

  private var isScopeAligned: Bool {
    store.scopeKey == scopeKey
  }

  private var effectiveSnapshot: MobileHomeScopeSnapshot {
    store.effectiveSnapshot(for: scopeKey)
  }

  private var effectiveSelectedCommodore: CommodoreSummary? {
    guard let id = isScopeAligned ? store.selectedCommodoreId : effectiveSnapshot.selectedCommodoreId else { return nil }
    return commodores.first { $0.commodoreId == id }
  }

  private var readyTaskForces: [TaskForceSummary] {
    scenePhase == .active && isRosterVerified && session.isValid && session.accessGrade == .full && taskForce.snapshot.phase == .ready ? taskForce.snapshot.rows : []
  }

  private var canCreateHomeEntity: Bool {
    isScopeAligned && session.isValid && session.accessGrade == .full && console.status == .connected
  }

  private func openCreateSheet(_ request: MobileHomeCreateRequest = MobileHomeCreateRequest()) {
    guard canCreateHomeEntity else { return }
    if store.isDrawerOpen { store.closeDrawer() }
    isCreateSheetVisible = true
    createRequest = request
  }

  /// A new Commodore has no Theater yet, so its settings follow the conversation (the Console lands there too).
  /// Waits until the create sheet is gone; a sheet cannot open over one that is closing.
  private func presentTheaterStepIfReady() {
    guard let id = pendingTheaterCommodoreId, !isCreateSheetVisible else { return }
    pendingTheaterCommodoreId = nil
    guard store.selectedCommodoreId == id, session.isValid, session.accessGrade == .full else { return }
    manageRoute = .theaters(id)
  }

  private func handleCreatedCommodore(_ commodoreId: String) {
    createRequest = nil
    pendingCreatedCommodoreId = commodoreId
    pendingCreatedTaskForceId = nil
    Task { @MainActor in
      await onRefresh()
      tryOpenPendingCreatedCommodore()
    }
  }

  private func handleCreatedTaskForce(_ taskForceId: String) {
    createRequest = nil
    pendingCreatedTaskForceId = taskForceId
    pendingCreatedCommodoreId = nil
    if taskForce.snapshot.phase == .hidden || taskForce.snapshot.phase == .failed {
      taskForce.retry()
    }
    tryOpenPendingCreatedTaskForce()
  }

  private func tryOpenPendingCreatedCommodore() {
    guard let targetId = pendingCreatedCommodoreId,
          isScopeAligned,
          session.isValid,
          let created = commodores.first(where: { $0.commodoreId == targetId }) else { return }
    pendingCreatedCommodoreId = nil
    openCommodoreWithMotion(created)
    if created.theaters.isEmpty {
      pendingTheaterCommodoreId = targetId
      presentTheaterStepIfReady()
    }
  }

  private func tryOpenPendingCreatedTaskForce() {
    guard let targetId = pendingCreatedTaskForceId,
          isScopeAligned,
          session.isValid,
          session.accessGrade == .full,
          taskForce.snapshot.phase == .ready,
          taskForce.snapshot.rows.contains(where: { $0.id == targetId }) else { return }
    pendingCreatedTaskForceId = nil
    _ = openTaskForce(targetId, from: taskForce.snapshot.generation)
  }

  private var showAdmiralActive: Bool {
    admiralEnabled && admiralStore != nil && isScopeAligned && session.isValid && session.accessGrade == .full
  }

  private func openAdmiralConversation() {
    guard showAdmiralActive else { return }
    if store.isDrawerOpen { store.closeDrawer() }
    if store.isSearchPresented { dismissSearch() }
    if let visit = activeTaskForceVisit { taskForce.close(visit) }
    if objectiveRouter.route != nil { objectiveRouter.closeImmediately() }
    if store.isAttentionListOpen { store.closeAttentionList(returnToOrigin: false) }
    returnToAdmiral = false
    withAnimation(reduceMotion ? .linear(duration: MobileHomeMotionSpec.reducedFadeDuration) : .timingCurve(0.22, 1, 0.36, 1, duration: MobileHomeMotionSpec.pushDuration)) {
      isAdmiralOpen = true
    }
    MobileHomeHaptics.selection()
  }

  private func closeAdmiralConversation() {
    guard isAdmiralOpen else { return }
    withAnimation(reduceMotion ? .linear(duration: MobileHomeMotionSpec.reducedFadeDuration) : .timingCurve(0.22, 1, 0.36, 1, duration: MobileHomeMotionSpec.popDuration)) {
      isAdmiralOpen = false
    }
  }

  private func drillDownFromAdmiralToCommodore(_ commodoreId: String) {
    guard let target = commodores.first(where: { $0.commodoreId == commodoreId }) else { return }
    returnToAdmiral = true
    isAdmiralOpen = false
    openCommodoreWithMotion(target)
  }

  private func drillDownFromAdmiralToTaskForce(_ taskForceId: String) {
    returnToAdmiral = true
    isAdmiralOpen = false
    _ = openTaskForce(taskForceId, from: taskForce.snapshot.generation)
  }

  private func drillDownFromAdmiralToObjective(commodoreId: String, objectiveId: String) {
    returnToAdmiral = true
    isAdmiralOpen = false
    onOpenObjective?(commodoreId, objectiveId)
  }

  private func admiralConversationLayer(isSplit: Bool) -> some View {
    Group {
      if let admiralStore {
        AdmiralConversationView(
          session: session,
          store: admiralStore,
          isSplit: isSplit,
          onBack: { closeAdmiralConversation() },
          onOpenDrawer: isSplit ? { openDrawerFromTrigger(.menuButton) } : nil,
          onOpenCommodore: { cid in drillDownFromAdmiralToCommodore(cid) },
          onOpenTaskForce: { tfId in drillDownFromAdmiralToTaskForce(tfId) },
          onOpenObjective: { cid, oid in drillDownFromAdmiralToObjective(commodoreId: cid, objectiveId: oid) }
        )
      }
    }
  }

  private var activeTaskForceVisit: TaskForceVisit? {
    guard isScopeAligned,
          session.isValid,
          session.accessGrade == .full,
          scenePhase == .active, isRosterVerified,
          taskForce.snapshot.phase == .ready,
          let visit = taskForce.snapshot.visit,
          taskForce.room?.roomId == visit.id else { return nil }
    return visit
  }

  private var memberNamesById: [String: String] {
    Dictionary(uniqueKeysWithValues: commodores.map { ($0.commodoreId, $0.displayName) })
  }

  /// Single exact-ID TaskForce entry point shared by Home roster and future Search injection.
  @discardableResult
  func openTaskForce(_ taskForceId: String, from generation: UUID) -> Bool {
    guard isScopeAligned,
          session.isValid,
          session.accessGrade == .full,
          scenePhase == .active,
          isRosterVerified else { return false }
    guard !store.isApprovalPanelOpen, taskForce.onOpenTaskForce(taskForceId, from: generation) else { return false }
    isAdmiralOpen = false
    focusCoordinator.cancelPending(clearReturnTarget: true)
    // Keep Home underneath the room, including when a removal ends the visit.
    store.selectTab(.home, isSplit: isSplit)
    if objectiveRouter.route != nil { objectiveRouter.closeImmediately() }
    return true
  }

  private func closeTaskForce(_ visit: TaskForceVisit) {
    guard taskForce.snapshot.visit == visit else { return }
    taskForce.close(visit)
    if store.activeTab != .home {
      store.selectTab(.home, isSplit: isSplit)
    }
  }

  private func taskForceRoomView(visit: TaskForceVisit, roomVM: TaskForceRoomViewModel, isSplit: Bool) -> some View {
    TaskForceRoomView(
      viewModel: roomVM,
      memberNames: memberNamesById,
      avatarBook: avatarBook,
      admiralStyle: admiralStore?.style ?? .default,
      isSplit: isSplit,
      useOwnTransition: true,
      strings: TaskForceStrings(),
      onClose: { closeTaskForce(visit) },
      onOpenDrawer: isSplit ? { openDrawerFromTrigger(.menuButton) } : nil,
      onOpenCommodore: { memberId in
        guard taskForce.snapshot.visit == visit,
              let owner = commodores.first(where: { $0.commodoreId == memberId }) else { return }
        openCommodoreWithMotion(owner)
      },
      onOpenObjective: { commodoreId, objectiveId in
        guard taskForce.snapshot.visit == visit else { return }
        onOpenObjective?(commodoreId, objectiveId)
      },
      ownsObjective: { [objectiveStore, archiveSearchAssembler] commodoreId, objectiveId in
        CommodoreObjectiveLinkIndex.owns(
          commodoreId: commodoreId,
          objectiveId: objectiveId,
          objectiveStore: objectiveStore,
          archiveData: archiveSearchAssembler?.searchStore.data
        )
      },
      resolveObjective: { [objectiveStore, archiveSearchAssembler] commodoreId, objectiveId in
        CommodoreObjectiveLinkIndex.preview(
          commodoreId: commodoreId,
          objectiveId: objectiveId,
          objectiveStore: objectiveStore,
          archiveData: archiveSearchAssembler?.searchStore.data
        )
      }
    )
    .id(visit.token)
    .environment(\.chatFiles, chatFileContext)
  }

  var body: some View {
    let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
    let attentionProjection = makeAttentionProjection(nowMs: max(nowMs, attentionExpiryTick))
    let showSearch = isScopeAligned && store.isSearchPresented
    let showDrawer = isScopeAligned && (store.isDrawerOpen || motion.drawerVisible)
    let showPhoneAttentionList = isScopeAligned && store.isAttentionListOpen && !isSplit
    let showApprovalPanel = hasLiveAttention && scenePhase == .active &&
      (store.isApprovalPanelOpen || store.attentionQueue?.selection != nil)
    // Keep the overlay mounted across momentary `.inactive` / privacy cover so filter/scroll
    // state survives inside `ConversationForeground`; content stays hidden until re-fetch completes.
    let activeObjectiveRoute: ObjectiveOverlayRoute? = (
      isScopeAligned
        && session.isValid
        && session.accessGrade == .full
        && objectiveRouter.route?.sessionKey == session.sessionKey
    ) ? objectiveRouter.route : nil
    let showObjectives = activeObjectiveRoute != nil
    let showPhoneTaskForce = !isSplit && activeTaskForceVisit != nil
    let showPhoneAdmiral = !isSplit && showAdmiralActive && isAdmiralOpen
    let showAdmiralReturnChip = showAdmiralActive && returnToAdmiral && !isAdmiralOpen
      && (store.isConversationPresented || activeTaskForceVisit != nil || showObjectives)
    let isArchiveSearchAuthorized = session.isValid && session.accessGrade == .full && console.status == .connected
      && isRosterVerified && scenePhase == .active && !showSearch && !showDrawer && !showApprovalPanel && !store.isAttentionListOpen
      && archiveSearchAssembler?.originScope == ArchiveSearchScopeKey(
        consoleId: session.activeConsoleId, accountKey: session.accountKey, sessionGeneration: session.sessionKey
      )
    let showArchiveSearch = isScopeAligned && isArchiveSearchAuthorized && !showObjectives && isArchiveSearchPresented
    let isBackgroundOccluded = showDrawer || showSearch || searchDismissing || showObjectives || showArchiveSearch || showPhoneTaskForce || showPhoneAdmiral || showPhoneAttentionList || showApprovalPanel
    let hideBothPanes = showDrawer || showSearch || searchDismissing || ((showObjectives || showArchiveSearch) && !isSplit) || showPhoneTaskForce || showPhoneAdmiral || showPhoneAttentionList || showApprovalPanel
    let drawerInteractive = showDrawer && !showSearch && !showObjectives && !showApprovalPanel && !showArchiveSearch && store.isDrawerOpen && motion.drawerFullyOpen

    let scene = ZStack(alignment: .leading) {
      Group {
        if let listWidth = splitListWidth {
          splitLayout(listWidth: listWidth, detailCovered: showObjectives || showApprovalPanel || showArchiveSearch, attentionProjection: attentionProjection)
            .onChange(of: store.isConversationPresented) { _, presented in
              handleConversationPresentation(presented)
            }
        } else {
          singlePaneLayout(attentionProjection: attentionProjection)
        }
      }
      .allowsHitTesting(!hideBothPanes)
      .environment(\.mobileHomeAccessibilityOccluded, hideBothPanes)
      .environment(\.commodoreAttentionProjection, hasLiveAttention ? attentionProjection : nil)
      .environment(\.openCommodoreAttention, handleAttentionRow)
      .environment(\.openCommodoreBoard, { owner in openAllObjectives(for: owner) })
      .environment(\.commodoreSessionBoard, objectiveStore)
      .environment(\.objectiveOwnerPort, objectiveOwnerPort)
      .environment(\.commodoreArchive, isArchiveSearchAuthorized ? archiveSearchAssembler : nil)
      .accessibilityElement(children: hideBothPanes ? .ignore : .contain)
      .accessibilityHidden(hideBothPanes)

      if showPhoneTaskForce, let visit = activeTaskForceVisit, let roomVM = taskForce.room {
        taskForceRoomView(visit: visit, roomVM: roomVM, isSplit: false)
          .allowsHitTesting(!showDrawer && !showSearch && !showObjectives && !showArchiveSearch && !showPhoneAttentionList && !showApprovalPanel)
          .accessibilityHidden(showDrawer || showSearch || showObjectives || showArchiveSearch || showPhoneAttentionList || showApprovalPanel)
          .zIndex(15)
      }

      if showPhoneAdmiral {
        admiralConversationLayer(isSplit: false)
          .transition(reduceMotion ? .opacity : .move(edge: .trailing))
          .allowsHitTesting(!showDrawer && !showSearch && !showObjectives && !showArchiveSearch && !showPhoneAttentionList && !showApprovalPanel)
          .accessibilityHidden(showDrawer || showSearch || showObjectives || showArchiveSearch || showPhoneAttentionList || showApprovalPanel)
          .zIndex(16)
      }

      if showAdmiralReturnChip, let admiralStore {
        VStack {
          HStack {
            Spacer()
            AdmiralReturnPillHost(store: admiralStore) {
              openAdmiralConversation()
            }
            .padding(.trailing, 14)
            .padding(.top, 98)
          }
          Spacer()
        }
        .zIndex(39)
      }

      // Keep the drawer's Metal views mounted so an edge drag doesn't have to create
      // a renderer for every row. Hidden content neither draws nor receives input.
      drawerOverlay(visible: showDrawer, allowPlayback: showDrawer && !showSearch, interactive: drawerInteractive)
        .opacity(showDrawer ? 1 : 0)
        .allowsHitTesting(showDrawer && !showSearch)
        .accessibilityElement(children: drawerInteractive ? .contain : .ignore)
        .accessibilityAddTraits(drawerInteractive ? .isModal : [])
        .accessibilityHidden(!drawerInteractive)
        .onChange(of: drawerInteractive) { _, ready in
          if ready { focusDrawerEntry() }
        }
        .zIndex(20)

      if showPhoneAttentionList {
        AttentionFullListView(
          rows: attentionProjection.rows,
          owners: attentionProjection.owners,
          avatarBook: avatarBook,
          embedded: false,
          onSelectRow: openQueuedRow,
          onBack: { dismissAttentionList() }
        )
        .transition(reduceMotion ? .opacity : .move(edge: .trailing))
        .accessibilityAddTraits(.isModal)
        .allowsHitTesting(!showObjectives && !showApprovalPanel)
        .accessibilityHidden(showObjectives || showApprovalPanel)
        .zIndex(25)
      }

      if showSearch {
        MobileHomeSearchOverlayView(
          query: $store.searchQuery,
          commodores: store.filteredCommodores(from: commodores),
          selectedCommodoreId: effectiveSnapshot.selectedCommodoreId,
          onSelectCommodore: { commodore in
            openCommodoreWithMotion(commodore)
          },
          onClose: dismissSearch,
          avatar: avatar
        )
        .transition(.opacity)
        .zIndex(30)
      }

      // Keep one browser identity when a window crosses the split threshold. Only
      // change its leading inset; the roster, tabs and vertical divider stay put.
      ZStack {
        if let activeObjectiveRoute {
          objectiveOverlayLayer(activeObjectiveRoute)
            .disabled(store.attentionQueue?.guardToken != nil)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .padding(.leading, splitListWidth.map { $0 + 1 } ?? 0)
      .allowsHitTesting(showObjectives)
      .zIndex(35)

      if let archiveSearchAssembler {
        ArchiveSearchAssemblerOverlay(
          assembler: archiveSearchAssembler,
          avatarBook: avatarBook,
          isScopeAligned: isScopeAligned,
          isAuthorized: isArchiveSearchAuthorized,
          isCoveredByObjectiveOverlay: showObjectives,
          onWillOpenArchiveFromToast: {
            dismissObjectiveOverlay()
          },
          isPresented: $isArchiveSearchPresented
        )
        .padding(.leading, splitListWidth.map { $0 + 1 } ?? 0)
        .environment(\.archiveHomeActions, ArchiveHomeActions(
          admiral: showAdmiralActive ? openAdmiralConversation : nil,
          flow: { openAllObjectives() }, attention: hasLiveAttention ? showHomeList : nil,
          objective: onOpenObjective, assembler: archiveSearchAssembler
        ))
        .zIndex(37)
      }

      if hasLiveAttention && scenePhase == .active && !showApprovalPanel && !handoffVisible {
        AttentionRequestBannerView(
          banner: bannerPresentation,
          onTick: { tickNowMs in
            syncAttentionBanner(nowMs: tickNowMs)
          },
          onOpen: {
            dismissAttentionBanner()
            openApprovalPanel()
          },
          onDismiss: {
            dismissAttentionBanner()
          }
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .zIndex(38)
      }

      if showApprovalPanel {
        decisionOverlay(attentionProjection)
          .accessibilityAddTraits(.isModal)
          .zIndex(store.attentionQueue?.selection?.request.kind == .ask ? 32 : 40)
      }
    }
    .environment(\.attentionCounts, attentionProjection.counts)
    .environment(\.computerUsers, computerUsers)
    .environment(\.remoteControlContext, remoteControlContext)
    .background(MobileHomePalette.canvas.ignoresSafeArea())
    .background {
      // Captures pre-keyboard safe area so IME presentation never collapses split mode.
      GeometryReader { proxy in
        Color.clear
          .onAppear { updateSafeWindowSize(proxy.size) }
          .onChange(of: proxy.size) { _, newSize in updateSafeWindowSize(newSize) }
      }
      .ignoresSafeArea(.keyboard)
    }
    .background {
      if let assembler = liveArchiveSearchAssembler {
        MoreArchiveSearchAssemblerObserver(
          assembler: assembler,
          store: assembler.searchStore,
          onAccessChanged: {
            configureMoreCallbacks()
            syncMoreCoordinator()
          },
          onBadgeCountChanged: { count in
            observedArchiveBadgeCount = count
            syncMoreCoordinator()
          },
          onArchiveSearchOpenChanged: { isOpen in
            if isOpen && moreCoordinator.effectiveSplitSelection == .card(MoreKeys.archive) {
              _ = moreCoordinator.openSplitArchiveSearch()
            } else if !isOpen && moreCoordinator.effectiveSplitSelection == .archiveSearch {
              moreCoordinator.handleSplitArchiveSearchBack()
            }
          },
          onActiveSurfaceChanged: { surface in
            guard surface == nil else { return }
            moreCoordinator.clearReturnDestinationForResultNavigation()
            if isSplit && effectiveSnapshot.activeTab == .more {
              moreCoordinator.handleSplitVisitClosed()
            }
          },
          onDestinationOpened: {
            moreCoordinator.clearReturnDestinationForResultNavigation()
          }
        )
      }
    }
    // Once an edge drag wins, releasing over the same row must not also tap it.
    scene
    .disabled(activeGesture != .none)
    .simultaneousGesture(horizontalNavigationGesture)
    .onKeyPress(.escape) {
      performBack() ? .handled : .ignored
    }
    .onAppear {
      store.switchScope(to: scopeKey)
      reconcileRosterState()
      syncMotionToStore()
      if let attentionStore {
        attentionItems = attentionStore.items
        attentionAccess = attentionStore.access
        if attentionStore.approvalsReady {
          hasObservedAttentionSnapshot = true
          syncAttentionBanner(nowMs: Int64(Date().timeIntervalSince1970 * 1000))
        }
      }
      lastMoreSessionKey = session.sessionKey
      configureMoreCallbacks()
      syncMoreCoordinator()
      armObjectiveOwnerPort()
    }
    .background { attentionUpdates(attentionProjection) }
    .onChange(of: attentionStore.map(ObjectIdentifier.init)) { _, _ in
      failedDecision = nil
      resetAttentionBannerState()
      store.clearAttentionReturnOrigin()
      store.closeApprovalPanel()
      store.clearFocusedQuestionAskId()
      attentionItems = attentionStore?.items ?? []
      if hasLiveAttention { attentionStore?.updateAttentionObjectives(attentionOwners) }
      syncMoreCoordinator()
    }
    .onChange(of: session.sessionKey) { _, newKey in
      armObjectiveOwnerPort()
      attentionItems = attentionStore?.items ?? []
      attentionAccess = attentionStore?.access
      store.clearAttentionReturnOrigin()
      store.closeApprovalPanel()
      store.clearFocusedQuestionAskId()
      failedDecision = nil
      resetAttentionBannerState()
      createRequest = nil
      pendingTheaterCommodoreId = nil
      pendingCreatedCommodoreId = nil
      pendingCreatedTaskForceId = nil
      if newKey != lastMoreSessionKey {
        lastMoreSessionKey = newKey
        moreSessionGeneration &+= 1
        moreReturnDestination = nil
      }
      configureMoreCallbacks()
      syncMoreCoordinator()
    }
    .onChange(of: isRosterVerified) { _, _ in armObjectiveOwnerPort() }
    .onChange(of: objectiveRouter.route) { old, new in
      if old != nil, new == nil, store.attentionQueue?.selection == nil { store.attentionQueue = nil }
      syncAttentionBanner(nowMs: Int64(Date().timeIntervalSince1970 * 1000))
      syncArchiveSearchRuntime()
    }
    .onChange(of: archiveSearchSyncKey, initial: true) { oldKey, newKey in
      if oldKey.assemblerIdentity != newKey.assemblerIdentity {
        moreCoordinator.cancelPendingDrawerAction()
        moreCoordinator.clearReturnDestinationForResultNavigation()
        observedArchiveBadgeCount = 0
        isArchiveSearchPresented = false
        configureMoreCallbacks()
      }
      if !oldKey.hasObjectiveOverlay && newKey.hasObjectiveOverlay {
        archiveSearchAssembler?.dismissOverlayForObjectiveOverlay()
      }
      syncArchiveSearchRuntime()
      syncMoreCoordinator()
    }
    .onDisappear {
      // The port lives in Home's state; drop the closure that captures this view so nothing outlives Home.
      objectiveOwnerPort.openCommodore = nil
      objectiveOwnerPort.setOwners([])
      archiveSearchAssembler?.suspendHome()
      focusCoordinator.cancelPending(clearReturnTarget: true)
      homeObjectivesStore.stopFeed()
      moreCoordinator.cancelPendingDrawerAction()
      settingsHomeBridge?.clear()
      moreCoordinator.updateCallbacks(MoreHostCallbacks(onNavigate: { _ in }))
    }
    .onChange(of: scopeKey) { _, newScope in
      isAdmiralOpen = false
      returnToAdmiral = false
      armObjectiveOwnerPort()
      resetGestureState()
      searchDismissing = false
      objectiveRouter.closeImmediately()
      createRequest = nil
      pendingTheaterCommodoreId = nil
      pendingCreatedCommodoreId = nil
      pendingCreatedTaskForceId = nil
      failedDecision = nil
      resetAttentionBannerState()
      if let visit = taskForce.snapshot.visit { taskForce.close(visit) }
      moreReturnDestination = nil
      homeObjectivesStore.stopFeed()
      focusCoordinator.cancelPending(clearReturnTarget: true)
      store.switchScope(to: newScope)
      reconcileRosterState()
      syncMotionToStore()
      moreSessionGeneration &+= 1
      lastMoreSessionKey = session.sessionKey
      configureMoreCallbacks()
      syncMoreCoordinator()
    }
    .onChange(of: showDrawer) { _, visible in
      if !visible && !store.isDrawerOpen {
        // A withdrawal or account change can land in the same frame as the dismissal.
        configureMoreCallbacks()
        syncMoreCoordinator()
        moreCoordinator.notifyDrawerDidClose()
      }
    }
    .onChange(of: moreSyncKey) { _, _ in
      configureMoreCallbacks()
      syncMoreCoordinator()
    }
    .onChange(of: settingsCallbackVersion) { _, _ in
      // Re-bind fresh Settings entry closures across open->close->reopen without bumping registrationVersion.
      configureMoreCallbacks()
    }
    .onChange(of: commodores) { _, _ in
      reconcileRosterState()
      armObjectiveOwnerPort()
      objectiveRouter.revalidate(session: session, commodores: commodores, isRosterVerified: isRosterVerified)
      tryOpenPendingCreatedCommodore()
    }
    // The roster may list a new Commodore while its look is still being saved, before anyone waits for it here.
    .onChange(of: pendingCreatedCommodoreId) { _, _ in
      tryOpenPendingCreatedCommodore()
    }
    .onChange(of: readyTaskForces.map(\.id)) { _, _ in
      tryOpenPendingCreatedTaskForce()
    }
    .onChange(of: isLoading) { _, _ in
      reconcileRosterState()
    }
    .onChange(of: isRefreshing) { _, _ in
      reconcileRosterState()
    }
    // Panels that open on top keep the plan in view; only moving to another screen returns Admiral to chat.
    .onChange(of: isAdmiralOpen && !store.isAttentionListOpen) { _, onScreen in
      if !onScreen { admiralStore?.leavePlanStage() }
    }
    .onChange(of: admiralEnabled) { _, enabled in
      if !enabled {
        isAdmiralOpen = false
        returnToAdmiral = false
      }
    }
    .onChange(of: errorMessage) { _, _ in
      reconcileRosterState()
    }
    .onChange(of: store.isDrawerOpen) { _, isOpen in
      guard isScopeAligned else { return }
      let drawerWidth = MobileHomeMotionSpec.drawerWidth(for: max(safeWindowSize.width, 320))
      motion.animateDrawer(to: isOpen ? 1 : 0, drawerWidth: drawerWidth, reducedMotion: reduceMotion)
      if isOpen {
        focusCoordinator.cancelPending()
      } else if !store.isSearchPresented, focusCoordinator.returnTarget != nil {
        focusCoordinator.queueReturn(fallback: fallbackReturnTarget)
        flushPendingFocusIfReady(isBackgroundOccluded: isBackgroundOccluded)
      }
    }
    .onChange(of: isBackgroundOccluded) { _, occluded in
      guard isScopeAligned else { return }
      if !occluded {
        flushPendingFocusIfReady(isBackgroundOccluded: false)
      } else if !store.isDrawerOpen && !store.isSearchPresented && !showObjectives {
        // An interactive opening can be cancelled without ever committing isDrawerOpen.
        focusCoordinator.captureReturnTarget(accessibilityFocus ?? fallbackReturnTarget)
        focusCoordinator.queueReturn(fallback: fallbackReturnTarget)
      }
    }
    .onChange(of: store.drawerGuidesToConversationSelection) { _, guided in
      if guided && drawerInteractive {
        focusDrawerRoster()
      }
    }
    .onChange(of: isSplit) { _, _ in
      recoverCancelledGesture()
      guard isScopeAligned else { return }
      motion.snapConversation(to: store.isConversationPresented && effectiveSelectedCommodore != nil ? 1 : 0)
      guard !isBackgroundOccluded else { return }
      if store.isConversationPresented {
        scheduleAccessibilityFocus(.conversationHeader)
      } else if let selectedId = store.selectedCommodoreId {
        scheduleAccessibilityFocus(.commodoreRow(selectedId))
      }
    }
    .onChange(of: isHorizontalGestureActive) { _, active in
      guard !active else { return }
      scheduleGestureRecoveryIfNeeded()
    }
    .onChange(of: scenePhase) { _, phase in
      // The port's closure checks the scene phase it captured; keep that snapshot current.
      armObjectiveOwnerPort()
      if phase != .active && dragAxis != .undecided {
        recoverCancelledGesture()
      }
      if phase == .active {
        objectiveRouter.revalidate(session: session, commodores: commodores, isRosterVerified: isRosterVerified)
      }
    }
    .task(id: homeObjectivesLoadKey) {
      guard isHomeObjectivesVisible, isRosterVerified else { return }
      await homeObjectivesStore.reloadAndWait(
        session: session,
        commodores: commodores,
        rosterError: errorMessage,
        isRosterRefreshing: isRefreshing
      )
    }
    .onChange(of: homeObjectivesFeedKey, initial: true) { _, _ in
      homeObjectivesStore.syncFeed(
        visible: isHomeObjectivesVisible,
        session: session,
        commodores: commodores
      ) {
        objectivesRetryNonce &+= 1
      }
    }
    .modifier(CommodoreManagement(
      session: session,
      commodores: commodores,
      taskForces: readyTaskForces,
      avatarBook: avatarBook,
      avatar: avatar,
      route: $manageRoute,
      onCreateTaskForce: { id in openCreateSheet(MobileHomeCreateRequest(kind: .taskForce, memberIds: [id])) }
    ))
    .sheet(item: $createRequest, onDismiss: {
      isCreateSheetVisible = false
      presentTheaterStepIfReady()
    }) { request in
      MobileHomeCreateSheetView(
        request: request,
        session: session,
        commodores: commodores,
        onCreatedCommodore: { id in handleCreatedCommodore(id) },
        onCreatedTaskForce: { id in handleCreatedTaskForce(id) },
        onClose: { createRequest = nil },
        avatar: avatar
      )
    }
  }

  private func scheduleGestureRecoveryIfNeeded() {
    Task { @MainActor in
      await Task.yield()
      if !isHorizontalGestureActive && dragAxis != .undecided {
        recoverCancelledGesture()
      }
    }
  }

  private var objectivePushAnimation: Animation {
    reduceMotion
      ? .linear(duration: MobileHomeMotionSpec.reducedFadeDuration)
      : .timingCurve(0.22, 1, 0.36, 1, duration: MobileHomeMotionSpec.pushDuration)
  }

  private var objectivePopAnimation: Animation {
    reduceMotion
      ? .linear(duration: MobileHomeMotionSpec.reducedFadeDuration)
      : .timingCurve(0.22, 1, 0.36, 1, duration: MobileHomeMotionSpec.popDuration)
  }

  @ViewBuilder
  private func objectiveOverlayLayer(_ route: ObjectiveOverlayRoute) -> some View {
    if let objectiveStore {
      let overlayTransition: AnyTransition = objectiveRouter.suppressTransition
        ? .identity
        : (reduceMotion ? .opacity : .move(edge: .trailing))
      ObjectiveBrowserView(
        store: objectiveStore,
        avatarBook: avatarBook,
        initialTarget: route.initialTarget,
        initialCommodoreFilter: route.initialCommodoreFilter,
        onArchiveStandalone: archiveSearchAssembler.map { assembler in
          { objective in await assembler.archiveStandaloneObjective(objective) }
        },
        onArchiveRootRecord: archiveSearchAssembler.map { assembler in
          { commodoreId, targetId, title in
            await assembler.archiveRootRecord(commodoreId: commodoreId, targetId: targetId, title: title)
          }
        },
        archivedFinishedSection: archiveSearchAssembler.map { assembler in
          { commodoreId in
            AnyView(
              ArchiveSearchArchivedFinishedSlotView(
                assembler: assembler,
                commodoreId: commodoreId,
                avatarBook: avatarBook,
                objectiveStrings: .current
              )
            )
          }
        },
        onReturnToOrigin: {
          dismissObjectiveOverlay()
        }
      )
      .id(route)
      .accessibilityAddTraits(isSplit ? [] : .isModal)
      .transition(overlayTransition)
      .onChange(of: session.sessionKey) { _, _ in
        objectiveRouter.revalidate(session: session, commodores: commodores, isRosterVerified: isRosterVerified)
      }
      .onChange(of: isRosterVerified) { _, verified in
        if verified {
          objectiveRouter.revalidate(session: session, commodores: commodores, isRosterVerified: true)
        }
      }
      .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
        objectiveRouter.revalidate(session: session, commodores: commodores, isRosterVerified: isRosterVerified)
      }
    }
  }

  // MARK: - Single-Pane Layout

  private func singlePaneLayout(attentionProjection: AttentionProjection) -> some View {
    let containerWidth = max(safeWindowSize.width, 320)
    let selected = effectiveSelectedCommodore
    return PhoneNavigation(
      store: store,
      motion: motion,
      width: containerWidth,
      reduceMotion: reduceMotion,
      accessibilityFocus: $accessibilityFocus,
      onPresentationChange: { presented in
        guard isScopeAligned else { return }
        motion.animateConversation(
          to: presented ? 1 : 0,
          baseDuration: presented ? MobileHomeMotionSpec.pushDuration : MobileHomeMotionSpec.popDuration,
          containerWidth: containerWidth,
          reducedMotion: reduceMotion
        )
        handleConversationPresentation(presented)
      },
      onConversationHidden: {
        guard isScopeAligned else { return }
        let occluded = store.isDrawerOpen || motion.drawerVisible || store.isSearchPresented || objectiveRouter.route != nil
        flushPendingFocusIfReady(isBackgroundOccluded: occluded)
      },
      onTab: { tab in
        if tab == .conversation && selected == nil {
          focusCoordinator.captureReturnTarget(.tab(.conversation))
        } else {
          focusCoordinator.cancelPending(clearReturnTarget: true)
        }
        store.selectTab(tab, isSplit: false)
      }
    ) {
      MobileHomeFeedView(
        console: console,
        commodores: commodores,
        selectedCommodore: selected,
        isLoading: isLoading,
        isRefreshing: isRefreshing,
        errorMessage: errorMessage,
        scrollAnchorId: scrollAnchorBinding,
        accessibilityFocus: $accessibilityFocus,
        openDrawer: { openDrawerFromTrigger(.menuButton) },
        openConsoleManager: openConsoleManager,
        onSelectCommodore: { commodore in
          openCommodoreWithMotion(commodore)
        },
        onRefresh: onRefresh,
        canBrowseObjectives: session.isValid && session.accessGrade == .full,
        activeObjectives: loadedHomeObjectives,
        onOpenObjectives: { openAllObjectives() },
        onOpenObjective: { item in openObjectiveFromHome(item) },
        attentionRows: attentionStore != nil ? attentionProjection.rows : [],
        onOpenAllAttention: { openHomeAttention() },
        taskForces: readyTaskForces,
        taskForceGeneration: taskForce.snapshot.generation,
        taskForcePhase: taskForce.snapshot.phase,
        taskForceUnavailable: taskForce.snapshot.unavailable,
        avatarBook: avatarBook,
        onSelectTaskForce: { id, generation in
          _ = openTaskForce(id, from: generation)
        },
        onRetryTaskForces: { taskForce.retry() },
        onDismissTaskForceUnavailable: { taskForce.dismissUnavailable() },
        onOpenSearch: homeSearchAction,
        onOpenCreate: canCreateHomeEntity ? { openCreateSheet() } : nil,
        admiralEnabled: showAdmiralActive,
        admiralStore: admiralStore,
        isAdmiralSelected: isAdmiralOpen,
        onOpenAdmiral: { openAdmiralConversation() },
        avatar: avatar
      )
    } more: {
      MoreHubView(
        coordinator: moreCoordinator,
        onOpenMenu: { openDrawerFromTrigger(.menuButton) },
        topBarCenter: {
          AnyView(moreHeader)
        },
        attentionBadge: { AttentionCountBadge(count: $0) },
        toolSheetContent: { activeTool in
          if let renderTool = morePorts?.renderToolContent {
            renderTool(activeTool)
          } else {
            EmptyView()
          }
        }
      )
      .refreshable { await onRefresh() }
    } conversation: { mounted in
      if let selected {
        MobileHomeConversationShellView(
          profileSession: isRosterVerified && session.accessGrade == .full && session.isValid ? session : nil,
          isKorean: (morePorts?.display.language ?? MoreStrings.current.language) == .ko,
          consoleId: scopeKey.activeConsoleId,
          commodore: selected,
          isSplit: false,
          showBody: mounted,
          accessibilityFocus: $accessibilityFocus,
          openDrawer: { openDrawerFromTrigger(.conversationMenuButton) },
          onBack: { store.returnToHomeFromConversation() },
          avatar: avatar,
          conversationContent: conversationContent
        )
        .id("\(scopeKey.activeConsoleId)::\(scopeKey.accountKey)::\(selected.commodoreId)")
        .environment(\.attentionFocusedAskId, store.focusedQuestionAskId)
        .environment(\.conversationCommodoreOpener, conversationCommodoreOpener)
        .environment(\.chatFiles, chatFileContext)
        .environment(\.scenePhase, mounted ? scenePhase : .inactive)
      }
    }
  }

  // MARK: - Two-Pane Split Layout

  private var moreHeader: some View {
    let isKorean = (morePorts?.display.language ?? MoreStrings.current.language) == .ko
    let snapshot = moreCoordinator.input
    let global = moreCoordinator.phoneProjection.canOpenSearch
    let unified = global || openLocalPalette != nil
    let rosterLabel = isKorean ? "사령관 검색" : "Search Commodores"
    return HStack(spacing: 4) {
      MobileHomeConsolePill(console: console, compact: true, action: { selectFromRail(openConsoleManager) })
      Button {
        guard currentMoreSessionScope.isValidSession,
              snapshot.interactionEpoch == moreCoordinator.input.interactionEpoch else { return }
        // Switching between split visits uses the rail's own lifecycle. Dismissing
        // Archive first would send its Back notification to the new search visit.
        if global, isSplit, objectiveRouter.route == nil,
           let card = moreCoordinator.splitProjection.cards.first(where: { $0.key == MoreKeys.search }) {
          moreCoordinator.selectSplitCard(card, capturedAt: snapshot)
          return
        }
        selectFromRail {
          if global {
            moreCoordinator.tapPhoneBottomSearch(capturedAt: snapshot)
          } else if let openLocalPalette {
            openLocalPalette.wrappedValue = true
          } else {
            openSearchFromTrigger(.moreSearch)
          }
        }
      } label: {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 17, weight: .medium))
          .foregroundStyle(FleetPalette.text)
          .frame(width: 44, height: 44)
      }
      .contextMenu {
        if unified {
          Button(rosterLabel) { selectFromRail { openSearchFromTrigger(.moreSearch) } }
        }
      }
      .accessibilityLabel(unified ? (isKorean ? "전체 검색" : "Search") : rosterLabel)
      .accessibilityHint(unified ? (isKorean ? "길게 눌러 사령관 검색" : "Hold to search Commodores") : "")
      .accessibilityFocused($accessibilityFocus, equals: .moreSearch)
      Button { Task { await onRefresh() } } label: {
        Image(systemName: "arrow.clockwise")
          .font(.system(size: 17, weight: .medium))
          .foregroundStyle(FleetPalette.text)
          .frame(width: 44, height: 44)
      }
      .disabled(isRefreshing)
      .accessibilityLabel(isKorean ? "목록 새로고침" : "Refresh list")
    }
    .buttonStyle(.plain)
  }

  private func selectFromRail(_ action: () -> Void) {
    guard isScopeAligned, session.isValid, scenePhase == .active else { return }
    if archiveSearchAssembler?.isOverlayPresented == true {
      archiveSearchAssembler?.dismissOverlayForObjectiveOverlay()
    }
    if objectiveRouter.route != nil {
      guard isRosterVerified else { return }
      // This is a new destination, not Back to the original objective launcher.
      focusCoordinator.cancelPending(clearReturnTarget: true)
      objectiveRouter.closeImmediately()
    }
    action()
  }

  @ViewBuilder
  private func splitLayout(
    listWidth: CGFloat,
    detailCovered: Bool,
    attentionProjection: AttentionProjection
  ) -> some View {
    if effectiveSnapshot.activeTab == .more && activeTaskForceVisit == nil {
      MoreSplitView(
        coordinator: moreCoordinator,
        railWidth: listWidth,
        railHeaderLeading: { AnyView(moreHeader) },
        railFooter: {
          AnyView(
            MobileHomeBottomTabBar(
              activeTab: effectiveSnapshot.activeTab,
              accessibilityFocus: $accessibilityFocus,
              onSelect: { tab in
                selectFromRail {
                  if tab == .conversation && effectiveSnapshot.selectedCommodoreId == nil {
                    focusCoordinator.captureReturnTarget(.tab(.conversation))
                  } else {
                    focusCoordinator.cancelPending(clearReturnTarget: true)
                  }
                  store.selectTab(tab, isSplit: true)
                }
              }
            )
          )
        },
        attentionBadge: { AttentionCountBadge(count: $0) },
        splitContent: { request in
          moreSplitDetailPane(request, attentionProjection: attentionProjection)
            .allowsHitTesting(!detailCovered)
            .disabled(detailCovered)
            .environment(\.mobileHomeAccessibilityOccluded, detailCovered)
            .accessibilityHidden(detailCovered)
        }
      )
      .onAppear {
        syncSplitArchiveSearchVisit(selection: moreCoordinator.effectiveSplitSelection)
      }
      .onChange(of: moreCoordinator.effectiveSplitSelection) { _, nextSelection in
        if nextSelection != .card(MoreKeys.attention) && store.isAttentionListOpen {
          store.closeAttentionList(returnToOrigin: false)
        }
        syncSplitArchiveSearchVisit(selection: nextSelection)
      }
      .onDisappear {
        dismissSplitArchiveSearchVisitIfNeeded()
      }
    } else {
      HStack(spacing: 0) {
        MobileHomeSplitListPane(
          console: console,
          commodores: commodores,
          selectedCommodoreId: effectiveSnapshot.selectedCommodoreId,
          activeTab: effectiveSnapshot.activeTab,
          isLoading: isLoading,
          isRefreshing: isRefreshing,
          errorMessage: errorMessage,
          scrollAnchorId: scrollAnchorBinding,
          accessibilityFocus: $accessibilityFocus,
          openConsoleManager: { selectFromRail { openConsoleManager() } },
          openSearch: { selectFromRail { openSearchFromTrigger(.searchButton) } },
          onSelectCommodore: { commodore in
            selectFromRail { openCommodoreWithMotion(commodore) }
          },
          onSelectTab: { tab in
            selectFromRail {
              if let visit = activeTaskForceVisit {
                if tab == .conversation { return }
                taskForce.close(visit)
              }
              if tab == .conversation && effectiveSnapshot.selectedCommodoreId == nil {
                focusCoordinator.captureReturnTarget(.tab(.conversation))
              } else {
                focusCoordinator.cancelPending(clearReturnTarget: true)
              }
              store.selectTab(tab, isSplit: true)
            }
          },
          onRefresh: onRefresh,
          taskForces: readyTaskForces,
          taskForceGeneration: taskForce.snapshot.generation,
          selectedTaskForceId: activeTaskForceVisit?.id,
          taskForcePhase: taskForce.snapshot.phase,
          taskForceUnavailable: taskForce.snapshot.unavailable,
          avatarBook: avatarBook,
          onSelectTaskForce: { id, generation in
            selectFromRail { _ = openTaskForce(id, from: generation) }
          },
          onRetryTaskForces: { taskForce.retry() },
          onDismissTaskForceUnavailable: { taskForce.dismissUnavailable() },
          onOpenCreate: canCreateHomeEntity ? { selectFromRail { openCreateSheet() } } : nil,
          admiralEnabled: showAdmiralActive,
          admiralStore: admiralStore,
          isAdmiralSelected: isAdmiralOpen,
          onOpenAdmiral: { selectFromRail { openAdmiralConversation() } },
          avatar: avatar
        )
        .frame(width: listWidth)

        Rectangle()
          .fill(MobileHomePalette.hairline)
          .frame(width: 1)
          .ignoresSafeArea(edges: [.top, .bottom])

        splitRightPane(attentionProjection: attentionProjection)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .allowsHitTesting(!detailCovered)
          .disabled(detailCovered)
          .environment(\.mobileHomeAccessibilityOccluded, detailCovered)
          .accessibilityHidden(detailCovered)
      }
    }
  }

  @ViewBuilder
  private func embeddedAttentionListPane(_ attentionProjection: AttentionProjection) -> some View {
    AttentionFullListView(
      rows: attentionProjection.rows,
      owners: attentionProjection.owners,
      avatarBook: avatarBook,
      embedded: true,
      onSelectRow: openQueuedRow,
      onOpenMenu: { openDrawerFromTrigger(.menuButton) }
    )
  }

  @ViewBuilder
  private func splitRightPane(attentionProjection: AttentionProjection) -> some View {
    if isScopeAligned && store.isAttentionListOpen {
      embeddedAttentionListPane(attentionProjection)
    } else if showAdmiralActive && isAdmiralOpen {
      admiralConversationLayer(isSplit: true)
    } else if let visit = activeTaskForceVisit, let roomVM = taskForce.room {
      taskForceRoomView(visit: visit, roomVM: roomVM, isSplit: true)
    } else if effectiveSnapshot.activeTab == .conversation, let selected = effectiveSelectedCommodore {
      MobileHomeConversationShellView(
        profileSession: isRosterVerified && session.accessGrade == .full && session.isValid ? session : nil,
        isKorean: (morePorts?.display.language ?? MoreStrings.current.language) == .ko,
        consoleId: scopeKey.activeConsoleId,
        commodore: selected,
        isSplit: true,
        accessibilityFocus: $accessibilityFocus,
        openDrawer: { openDrawerFromTrigger(.conversationHeader) },
        onBack: { store.returnToHomeFromConversation() },
        avatar: avatar,
        conversationContent: conversationContent
      )
      .id("\(scopeKey.activeConsoleId)::\(scopeKey.accountKey)::\(selected.commodoreId)")
      .environment(\.attentionFocusedAskId, store.focusedQuestionAskId)
      .environment(\.conversationCommodoreOpener, conversationCommodoreOpener)
      .environment(\.chatFiles, chatFileContext)
    } else {
      MobileHomeSplitOverviewView(
        console: console,
        commodores: commodores,
        session: session,
        objectivesStore: homeObjectivesStore,
        rosterError: errorMessage,
        isRefreshing: isRefreshing,
        accessibilityFocus: $accessibilityFocus,
        openDrawer: { openDrawerFromTrigger(.menuButton) },
        onSelectCommodore: { commodore in
          openCommodoreWithMotion(commodore)
        },
        onRefresh: onRefresh,
        onRetryObjectives: { objectivesRetryNonce &+= 1 },
        onOpenObjectives: { openAllObjectives() },
        onOpenObjective: { item in openObjectiveFromHome(item) },
        attentionProjection: attentionStore != nil ? attentionProjection : nil,
        onSelectAttention: openQueuedRow,
        onOpenAllAttention: showHomeList,
        taskForces: readyTaskForces,
        taskForceGeneration: taskForce.snapshot.generation,
        avatarBook: avatarBook,
        onSelectTaskForce: { id, generation in
          selectFromRail { _ = openTaskForce(id, from: generation) }
        },
        avatar: avatar
      )
      .id(session.sessionKey)
    }
  }

  // MARK: - Left Glass Drawer Overlay

  private func drawerOverlay(visible: Bool, allowPlayback: Bool, interactive: Bool) -> some View {
    let drawerWidth = MobileHomeMotionSpec.drawerWidth(for: max(safeWindowSize.width, 320))
    return DrawerMotionLayer(motion: motion, width: drawerWidth, reduceMotion: reduceMotion,
                             allowPlayback: allowPlayback, close: { store.closeDrawer() }) {
      MobileHomeGlassDrawerView(
        presence: session.conversationEvents.presence,
        activeTab: visible ? effectiveSnapshot.activeTab : .home,
        commodores: commodores,
        selectedCommodoreId: visible ? effectiveSnapshot.selectedCommodoreId : nil,
        guidesToConversationSelection: store.drawerGuidesToConversationSelection,
        accessibilityFocus: $accessibilityFocus,
        onSelectTab: { tab in
          if let visit = activeTaskForceVisit {
            if tab == .conversation { store.closeDrawer(); return }
            taskForce.close(visit)
          }
          if tab == .conversation && effectiveSnapshot.selectedCommodoreId == nil {
            store.guideDrawerToConversationSelection()
            focusDrawerRoster()
          } else {
            focusCoordinator.captureReturnTarget(.tab(tab))
            store.closeDrawer()
            store.selectTab(tab, isSplit: isSplit)
          }
        },
        onSelectCommodore: { commodore in
          openCommodoreWithMotion(commodore)
        },
        onOpenFlow: isRosterVerified && session.isValid && session.accessGrade == .full ? {
          store.closeDrawer()
          openAllObjectives()
        } : nil,
        opensGlobalSearch: moreCoordinator.drawerProjection.canOpenSearch,
        onOpenSearch: {
          focusCoordinator.captureReturnTarget(fallbackReturnTarget, preserveExisting: true)
          if moreCoordinator.drawerProjection.canOpenSearch {
            moreCoordinator.tapDrawerFooterSearch()
          } else {
            store.openSearch()
          }
        },
        onOpenConsoleManager: {
          focusCoordinator.cancelPending(clearReturnTarget: true)
          store.closeDrawer()
          openConsoleManager()
        },
        onClose: {
          store.closeDrawer()
        },
        isAccessible: interactive,
        moreCoordinator: moreCoordinator,
        onOpenCreate: canCreateHomeEntity ? { openCreateSheet() } : nil,
        taskForces: readyTaskForces,
        taskForceGeneration: taskForce.snapshot.generation,
        selectedTaskForceId: activeTaskForceVisit?.id,
        avatarBook: avatarBook,
        onSelectTaskForce: { id, generation in
          store.closeDrawer()
          _ = openTaskForce(id, from: generation)
        },
        admiralEnabled: showAdmiralActive,
        admiralStore: admiralStore,
        isAdmiralSelected: isAdmiralOpen,
        onOpenAdmiral: { openAdmiralConversation() },
        avatar: avatar
      )
      .allowsHitTesting(interactive)
    }
  }

  // MARK: - Horizontal Drag Gesture (No Vertical Scroll Interference)

  private var horizontalNavigationGesture: some Gesture {
    DragGesture(minimumDistance: MobileHomeMotionSpec.dragActivationDistance, coordinateSpace: .local)
      .updating($isHorizontalGestureActive) { _, state, _ in
        state = true
      }
      .onChanged { value in
        guard isScopeAligned, !store.isSearchPresented, !searchDismissing, !store.isApprovalPanelOpen,
              !store.isAttentionListOpen, objectiveRouter.route == nil, activeTaskForceVisit == nil else { return }
        if dragAxis == .vertical { return }

        let dx = value.translation.width
        let dy = value.translation.height

        if dragAxis == .undecided {
          let absX = abs(dx)
          let absY = abs(dy)
          guard hypot(absX, absY) >= MobileHomeMotionSpec.dragActivationDistance else { return }

          // Yield immediately if vertical scroll dominates.
          if absX <= absY * MobileHomeMotionSpec.horizontalDominanceRatio {
            dragAxis = .vertical
            return
          }

          let liveDrawer = motion.drawerProgress
          let liveConv = motion.conversationProgress
          let isDrawerVisible = liveDrawer > 0.01 || store.isDrawerOpen
          let isFromLeadingEdge = value.startLocation.x <= MobileHomeMotionSpec.edgeGuardWidth

          if isDrawerVisible {
            if dx < 0 || liveDrawer < 0.99 {
              dragAxis = .horizontal
              activeGesture = .drawer
              dragStartProgress = liveDrawer
              motion.setDrawerInteractive(liveDrawer)
            } else {
              dragAxis = .vertical
              return
            }
          } else if !isSplit && (liveConv > 0.01 || store.isConversationPresented) && isFromLeadingEdge && dx > 0 {
            dragAxis = .horizontal
            activeGesture = .conversationBack
            dragStartProgress = liveConv
            motion.setConversationInteractive(liveConv)
          } else if isFromLeadingEdge && dx > 0 && (!isSplit || store.activeTab != .conversation) {
            dragAxis = .horizontal
            activeGesture = .drawer
            dragStartProgress = liveDrawer
            motion.setDrawerInteractive(liveDrawer)
          } else {
            dragAxis = .vertical
            return
          }
        }

        let containerWidth = max(safeWindowSize.width, 320)
        switch activeGesture {
        case .drawer:
          let drawerWidth = max(1, MobileHomeMotionSpec.drawerWidth(for: containerWidth))
          motion.setDrawerInteractive(dragStartProgress + dx / drawerWidth)
        case .conversationBack:
          motion.setConversationInteractive(dragStartProgress - dx / containerWidth)
        case .none:
          break
        }
      }
      .onEnded { value in
        let endedAxis = dragAxis
        let endedGesture = activeGesture
        resetGestureState()

        guard isScopeAligned, endedAxis == .horizontal else { return }
        let containerWidth = max(safeWindowSize.width, 320)
        let velocityX = value.velocity.width

        switch endedGesture {
        case .drawer:
          let drawerWidth = max(1, MobileHomeMotionSpec.drawerWidth(for: containerWidth))
          let predictedProgress = min(1, max(0, dragStartProgress + value.predictedEndTranslation.width / drawerWidth))
          let shouldOpen: Bool
          if velocityX > MobileHomeMotionSpec.flickVelocityThreshold {
            shouldOpen = true
          } else if velocityX < -MobileHomeMotionSpec.flickVelocityThreshold {
            shouldOpen = false
          } else {
            shouldOpen = predictedProgress >= 0.45
          }

          motion.animateDrawer(
            to: shouldOpen ? 1 : 0,
            velocity: velocityX,
            drawerWidth: drawerWidth,
            reducedMotion: reduceMotion
          )
          if shouldOpen {
            store.openDrawer()
          } else {
            store.closeDrawer()
          }

        case .conversationBack:
          let predictedProgress = min(1, max(0, dragStartProgress - value.predictedEndTranslation.width / containerWidth))
          let shouldPop: Bool
          if velocityX > MobileHomeMotionSpec.flickVelocityThreshold {
            shouldPop = true
          } else if velocityX < -MobileHomeMotionSpec.flickVelocityThreshold {
            shouldPop = false
          } else {
            shouldPop = predictedProgress < 0.62
          }

          if shouldPop {
            motion.animateConversation(
              to: 0,
              baseDuration: MobileHomeMotionSpec.popDuration,
              velocity: velocityX,
              containerWidth: containerWidth,
              reducedMotion: reduceMotion
            )
            store.returnToHomeFromConversation()
          } else {
            if !store.isConversationPresented { store.selectTab(.conversation, isSplit: false) }
            motion.animateConversation(
              to: 1,
              baseDuration: MobileHomeMotionSpec.pushDuration,
              velocity: velocityX,
              containerWidth: containerWidth,
              reducedMotion: reduceMotion
            )
          }

        case .none:
          break
        }
      }
  }

  // MARK: - State, Motion & Accessibility Coordination

  private var scrollAnchorBinding: Binding<String?> {
    Binding(
      get: { isScopeAligned ? store.homeScrollAnchorId : effectiveSnapshot.homeScrollAnchorId },
      set: { newValue in
        guard isScopeAligned else { return }
        if store.homeScrollAnchorId != newValue {
          store.homeScrollAnchorId = newValue
        }
      }
    )
  }

  private struct ArchiveSearchSyncKey: Equatable {
    let consoleId: String
    let accountKey: String
    let sessionKey: String
    let isSessionValid: Bool
    let accessGrade: ConsoleAccessGrade
    let connectionStatus: MobileHomeConnectionStatus
    let isRosterVerified: Bool
    let commodoreIds: [String]
    let isSplit: Bool
    let isActivePhase: Bool
    let isOccluded: Bool
    let hasObjectiveOverlay: Bool
    let isAttentionBlocking: Bool
    let assemblerIdentity: ObjectIdentifier?
    let connectionIdentity: ObjectIdentifier
  }

  private var archiveSearchSyncKey: ArchiveSearchSyncKey {
    ArchiveSearchSyncKey(
      consoleId: session.activeConsoleId,
      accountKey: session.accountKey,
      sessionKey: session.sessionKey,
      isSessionValid: session.isValid,
      accessGrade: session.accessGrade,
      connectionStatus: console.status,
      isRosterVerified: isRosterVerified,
      commodoreIds: commodores.map(\.commodoreId),
      isSplit: isSplit,
      isActivePhase: scenePhase == .active,
      isOccluded: store.isDrawerOpen || store.isSearchPresented,
      hasObjectiveOverlay: objectiveRouter.route != nil,
      isAttentionBlocking: store.isApprovalPanelOpen || store.isAttentionListOpen,
      assemblerIdentity: archiveSearchAssembler.map(ObjectIdentifier.init),
      connectionIdentity: ObjectIdentifier(taskForce)
    )
  }

  private func syncArchiveSearchRuntime() {
    guard let archiveSearchAssembler else { return }
    // Route through the actual Home handler, without retaining the assembler through this view.
    var home = self
    home.archiveSearchAssembler = nil
    archiveSearchAssembler.bindTaskForce(ArchiveSearchTaskForcePort(
      currentSnapshot: { [taskForce] in taskForce.snapshot },
      snapshots: taskForce.$snapshot.eraseToAnyPublisher(),
      openTaskForce: home.openTaskForce(_:from:)
    ))
    archiveSearchAssembler.updateHomeRuntime(
      homeStore: store, commodores: commodores, isSplit: isSplit, openOwner: home.openCommodoreWithMotion
    )
    // The drawer masks the underlying view, but still uses the same authorized search entry.
    let isOccludedByOtherChrome = store.isSearchPresented
      || store.isApprovalPanelOpen || store.isAttentionListOpen
    let validIds = isRosterVerified ? Set(commodores.map(\.commodoreId)) : []
    let context = ArchiveSearchAccessContext(
      scope: ArchiveSearchScopeKey(
        consoleId: session.activeConsoleId,
        accountKey: session.accountKey,
        sessionGeneration: session.sessionKey
      ),
      isSessionValid: session.isValid,
      hasFullAccess: session.accessGrade == .full,
      isMonitoring: session.accessGrade == .monitoring,
      isForegroundActive: scenePhase == .active && !isOccludedByOtherChrome,
      isWindowFocused: scenePhase == .active,
      isConnected: console.status == .connected,
      validCommodoreIds: validIds
    )
    archiveSearchAssembler.updateAccessContext(context)
  }

  private var chatFileContext: ChatFileContext? {
    guard isScopeAligned, isRosterVerified, session.isValid, session.accessGrade == .full else { return nil }
    return ChatFileContext(session: session, roster: commodores)
  }

  /// OpenUI `@Open commodore:<id>` from a conversation: only an owner on the verified roster
  /// of this scope opens, through the same route as the drawer.
  private var conversationCommodoreOpener: ConversationCommodoreOpener {
    let canOpen: @MainActor (String) -> Bool = { id in
      isScopeAligned && isRosterVerified && session.isValid
        && commodores.contains(where: { $0.commodoreId == id })
    }
    return ConversationCommodoreOpener(canOpen: canOpen, open: { id in
      guard canOpen(id), let owner = commodores.first(where: { $0.commodoreId == id }) else { return }
      openCommodoreWithMotion(owner)
    })
  }

  private func openCommodoreWithMotion(_ commodore: CommodoreSummary) {
    isAdmiralOpen = false
    if let visit = taskForce.snapshot.visit {
      taskForce.close(visit)
    }
    focusCoordinator.cancelPending(clearReturnTarget: true)
    if store.isDrawerOpen || store.isSearchPresented {
      // Selecting another owner while already in conversation does not change tabs.
      focusCoordinator.queueReturn(fallback: .conversationHeader)
    }
    store.openCommodore(commodore.commodoreId, isSplit: isSplit)
  }

  private func openDrawerFromTrigger(_ trigger: MobileHomeAccessibilityTarget) {
    focusCoordinator.captureReturnTarget(trigger)
    store.openDrawer()
  }

  private var homeSearchAction: (() -> Void)? {
    guard isScopeAligned, session.isValid, console.status == .connected else { return nil }
    if session.accessGrade == .monitoring { return openLocalPalette.map { binding in { binding.wrappedValue = true } } }
    guard effectiveArchiveSearchStore != nil else { return nil }
    return { _ = liveArchiveSearchAssembler?.presentGlobalSearch(from: .home) }
  }

  private func openSearchFromTrigger(_ trigger: MobileHomeAccessibilityTarget) {
    focusCoordinator.captureReturnTarget(trigger)
    store.openSearch()
  }

  private func dismissSearch() {
    guard store.isSearchPresented else { return }
    focusCoordinator.queueReturn(fallback: fallbackReturnTarget)
    searchDismissing = true
    let fade = reduceMotion ? MobileHomeMotionSpec.reducedFadeDuration : 0.18
    withAnimation(.easeOut(duration: fade), completionCriteria: .removed) {
      store.closeSearch()
    } completion: {
      searchDismissing = false
    }
  }

  private func openAllObjectives(for owner: String? = nil) {
    guard scenePhase == .active, isRosterVerified, session.isValid, session.accessGrade == .full else { return }
    if let owner, !commodores.contains(where: { $0.commodoreId == owner }) { return }
    focusCoordinator.captureReturnTarget(owner == nil ? .flowButton : .conversationHeader)
    withAnimation(objectivePushAnimation) {
      objectiveRouter.openAll(session: session, commodoreId: owner)
    }
  }

  private func openObjectiveFromHome(_ item: MobileHomeActiveObjective) {
    guard scenePhase == .active,
          isRosterVerified,
          session.isValid,
          session.accessGrade == .full,
          let owner = commodores.first(where: { $0.commodoreId == item.commodoreId }) else { return }
    // Select the owner's conversation first so Back from detail returns directly to that conversation.
    openCommodoreWithMotion(owner)
    focusCoordinator.captureReturnTarget(.conversationHeader)
    withAnimation(objectivePushAnimation) {
      objectiveRouter.openDirect(
        commodoreId: item.commodoreId,
        objectiveId: item.id,
        session: session,
        commodores: commodores
      )
    }
  }

  private func dismissObjectiveOverlay() {
    guard objectiveRouter.route != nil else { return }
    if store.attentionQueue != nil, store.attentionQueue?.selection == nil { store.returnToAttentionList() }
    focusCoordinator.queueReturn(fallback: fallbackReturnTarget)
    withAnimation(objectivePopAnimation) {
      objectiveRouter.close()
    }
  }

  // MARK: - Attention Navigation, Banner & Approval Panel

  private func attentionUpdates(_ attentionProjection: AttentionProjection) -> some View {
    Color.clear
      .onReceive(attentionItemsPublisher) { items in
        let ready = attentionStore?.approvalsReady == true
        guard items != attentionItems || ready != hasObservedAttentionSnapshot else { return }
        attentionItems = items
        hasObservedAttentionSnapshot = ready
        if ready { syncAttentionBanner(nowMs: Int64(Date().timeIntervalSince1970 * 1000)) }
        else { bannerState = AttentionBannerState(); bannerPresentation = nil }
        syncMoreCoordinator()
      }
      .onReceive(attentionAccessPublisher) { access in
        if attentionAccess != access {
          attentionAccess = access
          syncMoreCoordinator()
        }
      }
      .onChange(of: attentionOwners, initial: true) { _, owners in
        guard hasLiveAttention, case .loaded = homeObjectivesStore.state else { return }
        attentionStore?.updateAttentionObjectives(owners)
        // The first decoded computer snapshot can arrive only after the board index.
        if !owners.isEmpty && !hasIndexedAttention {
          hasIndexedAttention = true
          bannerState = AttentionBannerState()
          attentionItems = attentionStore?.items ?? []
        }
        syncAttentionBanner(nowMs: Int64(Date().timeIntervalSince1970 * 1000))
        syncMoreCoordinator()
      }
      .onReceive(session.conversationEvents.handoffs.$banner.map { $0 != nil }.removeDuplicates()) { visible in
        guard handoffVisible != visible else { return }
        handoffVisible = visible
        syncAttentionBanner(nowMs: Int64(Date().timeIntervalSince1970 * 1000))
      }
      .onChange(of: ObjectIdentifier(attentionProjection)) { _, _ in reconcileQueue() }
      // Covers a new handoff and one whose time just ran out.
      .onChange(of: attentionProjection.handoffs) { _, _ in syncMoreCoordinator() }
      .task(id: MonitoringRefresh(active: scenePhase == .active, roster: console.lastUpdatedAt)) {
        if scenePhase == .active { await session.remoteControl.refreshForMonitoring() }
      }
      .onChange(of: homeObjectivesStore.state) { _, phase in
        if case .loaded = phase, store.attentionQueue?.pendingResult != nil { reconcileQueue() }
      }
      .onReceive(objectiveStore?.$isMutating.eraseToAnyPublisher() ?? Just(false).eraseToAnyPublisher()) { writing in
        guard objectiveWriteInProgress != writing else { return }
        objectiveWriteInProgress = writing
        if !writing, store.attentionQueue != nil { objectivesRetryNonce &+= 1 }
      }
      .task(id: scenePhase == .active && hasLiveAttention ? store.attentionQueue?.guardToken : nil) {
        guard scenePhase == .active, hasLiveAttention, let token = store.attentionQueue?.guardToken else { return }
        do { try await Task.sleep(for: AttentionQueue.guardDuration) } catch { return }
        store.attentionQueue?.unlock(token)
      }
      .task(id: attentionProjection.refreshAt) {
        let deadline = attentionProjection.refreshAt
        let delta = deadline - Int64(Date().timeIntervalSince1970 * 1000)
        if delta > 0 { try? await Task.sleep(for: .milliseconds(delta)) }
        if !Task.isCancelled { attentionExpiryTick = Int64(Date().timeIntervalSince1970 * 1000) }
      }
  }

  private func currentProjection() -> AttentionProjection? {
    guard hasLiveAttention, scenePhase == .active, let attentionStore else { return nil }
    return projectionCache.projection(items: attentionStore.items.filter { $0.selection.scope == attentionStore.scope },
      objectives: loadedHomeObjectives, commodores: commodores, handoffs: session.remoteControl.handoffs, now: Int64(Date().timeIntervalSince1970 * 1000),
      english: !AttentionStrings.current.isKorean)
  }

  private func openHomeAttention() {
    guard let projection = currentProjection() else { return }
    focusCoordinator.captureReturnTarget(.attentionSeeAll)
    withAnimation(objectivePushAnimation) {
      store.openHomeAttention(rows: projection.rows) { row in
        if case .question = row.destination { openQueuedRow(row) }
        else { handleAttentionRow(row) }
      }
    }
  }

  private func showHomeList() {
    guard hasLiveAttention, scenePhase == .active else { return }
    focusCoordinator.captureReturnTarget(.attentionSeeAll)
    withAnimation(objectivePushAnimation) { store.openAttentionList(from: .home) }
  }

  private func openQueuedRow(_ row: AttentionRow) {
    guard let projection = currentProjection(), let queue = AttentionQueue(row: row, projection: projection) else { return }
    withAnimation(AttentionMotion.standardAnimation(reducedMotion: reduceMotion)) {
      if !store.isAttentionListOpen { store.openAttentionList(from: effectiveSnapshot.activeTab) }
      store.attentionQueue = queue
      presentQueuedRow(row)
    }
  }

  private func presentQueuedRow(_ row: AttentionRow) {
    switch row.destination {
    case .approvals: openApprovalPanel()
    case .question: break // The shared question card is mounted over the original list.
    case let .information(owner, id), let .commander(owner, id):
      openObjectiveFromAttention(ownerId: owner, objectiveId: id)
    case .entry: store.returnToAttentionList()
    }
  }

  private func reconcileQueue(result: AttentionSubmitResult? = nil) {
    if let result { store.attentionQueue?.pendingResult = result }
    guard var queue = store.attentionQueue, let projection = currentProjection() else { return }
    // A transient reload, partial roster or inactive scene is not proof of removal.
    if case .loading = homeObjectivesStore.state { return }
    if queue.pendingResult == nil && (queue.selection == nil || queue.selection?.request.kind == .computer) {
      guard case .loaded = homeObjectivesStore.state, homeObjectivesStore.partialError == nil,
            objectiveStore?.isMutating != true else { return }
    }
    let update = queue.reconcile(projection)
    withAnimation(AttentionMotion.standardAnimation(reducedMotion: reduceMotion)) {
      store.attentionQueue = queue
      guard update != .stay else { return }
      if objectiveRouter.route != nil { objectiveRouter.close() }
      store.closeApprovalPanel()
      if case let .advance(next) = update { presentQueuedRow(next) }
      else { store.returnToAttentionList() }
    }
  }

  private func decisionState(_ selection: AttentionSelection, _ projection: AttentionProjection) -> AttentionCardState {
    var state = projection.cardState(selection)
    if store.attentionQueue?.submitting == true { state.isSubmitting = true }
    if store.attentionQueue?.guardToken != nil, selection.request.kind != .ask { state.isReadOnly = true }
    if store.attentionQueue?.failed == true || failedDecision?.request == selection.request {
      state.errorMessage = AttentionStrings.current.submitFailure
    }
    return state
  }

  @ViewBuilder
  private func decisionOverlay(_ projection: AttentionProjection) -> some View {
    let queue = store.attentionQueue
    if let selection = queue?.selection, selection.request.kind == .ask {
      AttentionQueuedQuestionView(selection: selection, cardState: decisionState(selection, projection),
        guarded: queue?.guardToken != nil, onDecision: submitAttentionDecision, onBack: dismissApprovalPanel,
        onOpenObjective: selection.request.questionObjectiveId.map { id in
          { openObjectiveFromAttention(ownerId: selection.request.ownerId, objectiveId: id) }
        })
        .environment(\.queuedQuestionDraft, queue?.draft)
    } else {
      AttentionApprovalPanelView(
        selections: queue?.selection.map { [$0] } ?? (queue?.row.handoffSpaceId == nil ? projection.selections : []),
        handoffs: queue.map { projection.handoff(for: $0.row).map { [$0] } ?? [] } ?? projection.handoffs,
        handoffSource: projection.remoteNames.source,
        stateForSelection: { decisionState($0, projection) },
        isReadOnly: session.accessGrade != .full || attentionAccess != .full,
        onDecision: submitAttentionDecision, onClose: dismissApprovalPanel, returnsToList: queue != nil
      )
    }
  }

  private func openAttentionListFromMore() {
    guard hasLiveAttention, scenePhase == .active else { return }
    focusCoordinator.captureReturnTarget(.tab(.more))
    withAnimation(objectivePushAnimation) {
      store.openAttentionList(from: .more)
    }
  }

  private func dismissAttentionList() {
    guard store.isAttentionListOpen else { return }
    focusCoordinator.queueReturn(fallback: fallbackReturnTarget)
    withAnimation(objectivePopAnimation) {
      store.closeAttentionList(returnToOrigin: !isSplit)
    }
  }

  private func openApprovalPanel() {
    guard hasLiveAttention, scenePhase == .active else { return }
    focusCoordinator.captureReturnTarget(accessibilityFocus ?? fallbackReturnTarget, preserveExisting: true)
    withAnimation(AttentionMotion.standardAnimation(reducedMotion: reduceMotion)) {
      store.openApprovalPanel()
    }
  }

  private func dismissApprovalPanel() {
    guard store.isApprovalPanelOpen || store.attentionQueue != nil else { return }
    focusCoordinator.queueReturn(fallback: fallbackReturnTarget)
    withAnimation(AttentionMotion.standardAnimation(reducedMotion: reduceMotion)) {
      store.returnToAttentionList()
    }
  }

  private func submitAttentionDecision(_ selection: AttentionSelection, _ decision: AttentionDecision) {
    guard let attentionStore, hasLiveAttention, scenePhase == .active,
          selection.scope == attentionStore.scope, commodores.contains(where: { $0.id == selection.request.ownerId }) else { return }
    let visit = store.attentionQueue?.visit
    if visit != nil, store.attentionQueue?.start(selection) != true { return }
    failedDecision = nil
    Task { @MainActor in
      guard hasLiveAttention, scenePhase == .active, visit == store.attentionQueue?.visit else {
        if let visit, visit == store.attentionQueue?.visit { reconcileQueue(result: .blocked(.noActiveSession)) }
        return
      }
      let result = await attentionStore.submit(selection, decision: decision)
      guard selection.scope == attentionStore.scope, visit == store.attentionQueue?.visit else { return }
      if visit != nil {
        reconcileQueue(result: result)
      } else if case .uncertain = result {
        failedDecision = selection
      }
    }
  }

  private func handleAttentionRow(_ row: AttentionRow) {
    guard currentProjection()?.rows.contains(row) == true else { return }
    switch row.destination {
    case .approvals:
      openApprovalPanel()

    case let .information(ownerId, objectiveId), let .commander(ownerId, objectiveId):
      // Every objective row, including a waiting session, opens the objective detail.
      openObjectiveFromAttention(ownerId: ownerId, objectiveId: objectiveId)

    case let .question(ownerId, askId):
      guard commodores.contains(where: { $0.commodoreId == ownerId }) else { return }
      focusCoordinator.cancelPending(clearReturnTarget: true)
      if let visit = activeTaskForceVisit { taskForce.close(visit) }
      store.openQuestion(commodoreId: ownerId, askId: askId, isSplit: isSplit)

    case .entry:
      // Unregistered plugin entries are filtered by AttentionProjection; never fall back to chat.
      break
    }
  }

  /// Re-armed from the existing roster, session, scope and verification handlers (no per-render key), so the
  /// port never carries an older login's roster; `open` re-checks roster and access at tap time anyway.
  private func armObjectiveOwnerPort() {
    let allowed = isRosterVerified && session.isValid && session.accessGrade == .full
    objectiveOwnerPort.setOwners(allowed ? Set(commodores.map(\.commodoreId)) : [])
    objectiveOwnerPort.openCommodore = allowed ? { id in openOwnerConversationFromObjective(id) } : nil
  }

  /// "Talk to the Commodore" on an objective detail: close the objective (or search) on top, then open the
  /// owner's existing conversation. The roster and access are checked again at tap time.
  private func openOwnerConversationFromObjective(_ commodoreId: String) {
    guard scenePhase == .active, isRosterVerified, session.isValid, session.accessGrade == .full,
          let owner = commodores.first(where: { $0.commodoreId == commodoreId }) else { return }
    selectFromRail { openCommodoreWithMotion(owner) }
  }

  private func openObjectiveFromAttention(ownerId: String, objectiveId: String) {
    guard scenePhase == .active,
          isRosterVerified,
          session.isValid,
          session.accessGrade == .full,
          commodores.contains(where: { $0.commodoreId == ownerId }) else { return }
    if let visit = activeTaskForceVisit { taskForce.close(visit) }
    // Keep the list mounted below the detail overlay to retain its scroll position.
    focusCoordinator.captureReturnTarget(accessibilityFocus ?? fallbackReturnTarget)
    withAnimation(objectivePushAnimation) {
      objectiveRouter.openDirect(
        commodoreId: ownerId,
        objectiveId: objectiveId,
        session: session,
        commodores: commodores
      )
    }
  }

  private func syncAttentionBanner(nowMs: Int64) {
    guard let attentionStore,
          hasLiveAttention, attentionStore.approvalsReady,
          isRosterVerified,
          scenePhase == .active,
          hasObservedAttentionSnapshot, hasIndexedAttention else {
      bannerPresentation = nil
      return
    }
    let projection = makeAttentionProjection(nowMs: nowMs)
    let viewingObjectiveId = objectiveRouter.route?.initialTarget?.objectiveId
    let uses = attentionItems.map(\.selection).filter { $0.scope == attentionStore.scope && $0.request.kind == .computer }.map(\.request)
    bannerState.update(uses, viewing: viewingObjectiveId, now: nowMs)
    if let req = bannerState.visibleRequest(handoffVisible: handoffVisible, now: nowMs), projection.uses.contains(req),
       case let .computer(_, _, _, expiresAt) = req.payload {
      let title = projection.titleFor(req) ?? ""
      bannerPresentation = AttentionBannerPresentation(
        id: req.id,
        title: title,
        expiresAt: expiresAt
      )
    } else {
      bannerPresentation = nil
    }
  }

  private func dismissAttentionBanner() {
    if let id = bannerState.request?.id {
      bannerState.dismiss(id: id)
    }
    bannerPresentation = nil
  }

  private func resetAttentionBannerState() {
    bannerState = AttentionBannerState()
    bannerPresentation = nil
    hasObservedAttentionSnapshot = false
    hasIndexedAttention = false
  }

  @discardableResult
  private func performBack() -> Bool {
    if store.isApprovalPanelOpen || (store.attentionQueue != nil && objectiveRouter.route == nil) {
      dismissApprovalPanel()
      return true
    }
    if store.isDrawerOpen { return store.handleBack(isSplit: isSplit) }
    if let archiveSearchAssembler, archiveSearchAssembler.isOverlayPresented {
      archiveSearchAssembler.dismissActiveVisit()
      return true
    }
    if objectiveRouter.route != nil {
      dismissObjectiveOverlay()
      return true
    }
    if store.isSearchPresented {
      dismissSearch()
      return true
    }
    if searchDismissing { return true }
    if store.isAttentionListOpen {
      dismissAttentionList()
      return true
    }
    if let visit = activeTaskForceVisit {
      closeTaskForce(visit)
      return true
    }
    if isAdmiralOpen {
      closeAdmiralConversation()
      return true
    }
    return store.handleBack(isSplit: isSplit)
  }

  private func updateSafeWindowSize(_ size: CGSize) {
    guard size.width > 0, size.height > 0 else { return }
    if abs(size.width - safeWindowSize.width) > 0.5 || abs(size.height - safeWindowSize.height) > 0.5 {
      safeWindowSize = size
    }
  }

  private func reconcileRosterState() {
    store.reconcileCommodores(
      commodores,
      isLoading: isLoading,
      isRefreshing: isRefreshing,
      errorMessage: errorMessage
    )
    if store.selectedCommodoreId == nil && motion.hasConversationProgress {
      motion.snapConversation(to: 0)
    }
  }

  private func syncMotionToStore() {
    let showConv = store.isConversationPresented && effectiveSelectedCommodore != nil
    motion.snapConversation(to: showConv ? 1 : 0)
    motion.snapDrawer(to: store.isDrawerOpen ? 1 : 0)
  }

  private func resetGestureState() {
    dragAxis = .undecided
    activeGesture = .none
  }

  private func recoverCancelledGesture() {
    let interrupted = activeGesture
    resetGestureState()
    let containerWidth = max(safeWindowSize.width, 320)
    switch interrupted {
    case .drawer:
      let drawerWidth = MobileHomeMotionSpec.drawerWidth(for: containerWidth)
      motion.animateDrawer(
        to: store.isDrawerOpen ? 1 : 0,
        drawerWidth: drawerWidth,
        reducedMotion: reduceMotion
      )
    case .conversationBack:
      let target: CGFloat = store.isConversationPresented ? 1 : 0
      motion.animateConversation(
        to: target,
        baseDuration: target > 0.5 ? MobileHomeMotionSpec.pushDuration : MobileHomeMotionSpec.popDuration,
        containerWidth: containerWidth,
        reducedMotion: reduceMotion
      )
    case .none:
      break
    }
  }

  private func focusDrawerEntry() {
    if store.drawerGuidesToConversationSelection {
      focusDrawerRoster()
    } else {
      scheduleAccessibilityFocus(.drawerHeader)
    }
  }

  private func focusDrawerRoster() {
    if let first = commodores.first {
      scheduleAccessibilityFocus(.drawerCommodore(first.commodoreId))
    } else {
      scheduleAccessibilityFocus(.drawerRosterPrompt)
    }
  }

  private var fallbackReturnTarget: MobileHomeAccessibilityTarget {
    if store.isConversationPresented {
      return isSplit ? .conversationHeader : .conversationMenuButton
    }
    return .menuButton
  }

  private func handleConversationPresentation(_ presented: Bool) {
    guard isScopeAligned else { return }
    let fallback: MobileHomeAccessibilityTarget
    if presented {
      fallback = .conversationHeader
    } else if store.activeTab == .more {
      fallback = .tab(.more)
    } else {
      fallback = store.selectedCommodoreId.map { .commodoreRow($0) } ?? .menuButton
    }
    focusCoordinator.queueReturn(fallback: fallback)
    flushPendingFocusIfReady(isBackgroundOccluded: store.isDrawerOpen || motion.drawerVisible || store.isSearchPresented)
  }

  private func flushPendingFocusIfReady(isBackgroundOccluded: Bool) {
    let closingConversation = !isSplit && !store.isConversationPresented && motion.hasConversationProgress
    if let target = focusCoordinator.consumeIfReady(isOccluded: isBackgroundOccluded || searchDismissing || closingConversation) {
      scheduleAccessibilityFocus(target)
    }
  }

  private func scheduleAccessibilityFocus(_ target: MobileHomeAccessibilityTarget) {
    guard UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning else { return }
    let scheduledGeneration = focusCoordinator.generation
    Task { @MainActor in
      await Task.yield()
      guard !Task.isCancelled, isScopeAligned, focusCoordinator.generation == scheduledGeneration else { return }
      accessibilityFocus = target
    }
  }

  // MARK: - More Ports Coordination

  /// Structural registration signature — excludes badge counts, language, and lightMotion
  /// so cosmetic/count updates never bump `moreRegistrationVersion` or discard valid selection.
  private struct MoreRegistrationSignature: Equatable {
    let hasAttention: Bool
    let attentionStoreId: ObjectIdentifier?
    let hasArchiveSearch: Bool
    let archiveAssemblerId: ObjectIdentifier?
    let hasCommandBoard: Bool
    let hasSettings: Bool
    let settingsSectionIds: [String]
    let railEntryIds: [String]
    let isSplit: Bool
  }

  private struct MoreSyncKey: Equatable {
    let scope: MoreSessionScope
    let registrationSignature: MoreRegistrationSignature
    let settingsSections: [MoreSettingsSectionRegistration]
    let language: MoreLanguage
    let lightMotion: Bool
    let attentionCount: Int?
    let archiveBadgeCount: Int?
    let commandBoardReviewCount: Int?
    let pluginAttentionCounts: [String: Int]
  }

  private var liveArchiveSearchAssembler: ArchiveSearchHomeAssembler? {
    guard let assembler = archiveSearchAssembler, !assembler.isRetired else { return nil }
    let expectedScope = ArchiveSearchScopeKey(
      consoleId: scopeKey.activeConsoleId,
      accountKey: scopeKey.accountKey,
      sessionGeneration: session.sessionKey
    )
    guard assembler.originScope == expectedScope else { return nil }
    return assembler
  }

  private var effectiveArchiveSearchStore: ArchiveSearchStore? {
    guard let search = liveArchiveSearchAssembler?.searchStore, search.accessContext.canReadAndAct else { return nil }
    return search
  }

  private var resolvedMoreAttentionEntry: MoreAttentionEntry? {
    guard let ports = attentionPorts else { return nil }
    return MoreAttentionEntry(count: ports.rows.count, openList: ports.openList)
  }

  private var currentMoreSessionScope: MoreSessionScope {
    let selected = effectiveSelectedCommodore
    let mappedGrade: MoreAccessGrade?
    if session.isValid {
      switch session.accessGrade {
      case .full: mappedGrade = .full
      case .monitoring: mappedGrade = .monitoring
      }
    } else {
      mappedGrade = nil
    }
    return MoreSessionScope(
      consoleId: scopeKey.activeConsoleId,
      accountKey: scopeKey.accountKey,
      sessionGeneration: moreSessionGeneration,
      commodoreId: selected?.commodoreId,
      // Never pick an arbitrary first available theater; pass nil when no theater is explicitly selected.
      theaterId: nil,
      accessGrade: mappedGrade,
      isConnected: isScopeAligned
        && isRosterVerified
        && session.isValid
        && console.status == .connected
        && !store.isApprovalPanelOpen,
      isForeground: scenePhase == .active,
      hasWindowFocus: moreWindowFocused
    )
  }

  private var currentMoreRegistrationSignature: MoreRegistrationSignature {
    let splitSettingsIds = (morePorts?.settings?.renderSplitSection != nil)
      ? (morePorts?.settings?.sections.map(\.id) ?? [])
      : []
    return MoreRegistrationSignature(
      hasAttention: resolvedMoreAttentionEntry != nil,
      attentionStoreId: attentionStore.map(ObjectIdentifier.init),
      hasArchiveSearch: effectiveArchiveSearchStore != nil,
      archiveAssemblerId: liveArchiveSearchAssembler.map(ObjectIdentifier.init),
      hasCommandBoard: morePorts?.commandBoard != nil,
      hasSettings: morePorts?.settings != nil,
      settingsSectionIds: isSplit ? splitSettingsIds : (morePorts?.settings?.sections.map(\.id) ?? []),
      railEntryIds: morePorts?.railEntries.map(\.id) ?? [],
      isSplit: isSplit
    )
  }

  private var moreSyncKey: MoreSyncKey {
    let scope = currentMoreSessionScope
    let effectiveAttention = resolvedMoreAttentionEntry
    return MoreSyncKey(
      scope: scope,
      registrationSignature: currentMoreRegistrationSignature,
      settingsSections: morePorts?.settings?.sections ?? [],
      language: morePorts?.display.language ?? MoreStrings.current.language,
      lightMotion: morePorts?.display.lightMotion ?? false,
      attentionCount: effectiveAttention?.count,
      archiveBadgeCount: effectiveArchiveSearchStore != nil ? observedArchiveBadgeCount : nil,
      commandBoardReviewCount: morePorts?.commandBoard?.reviewCount,
      pluginAttentionCounts: morePorts?.pluginAttentionCounts ?? [:]
    )
  }

  private func configureMoreCallbacks() {
    moreCoordinator.updateCallbacks(
      MoreHostCallbacks(
        onNavigate: { target in
          handleMoreNavigation(target)
        },
        returnSlot: MoreReturnSlot(
          get: { moreReturnDestination },
          set: { moreReturnDestination = $0 }
        ),
        onRequestDrawerClose: {
          store.closeDrawer()
        },
        // The split pane already renders the shared full list. Opening a second list
        // here would revoke the archive/search slots while Attention is selected.
        onExplicitSplitAttentionTap: { dismissSplitArchiveSearchVisitIfNeeded() }
      )
    )
  }

  private func syncMoreCoordinator() {
    let scope = currentMoreSessionScope
    let signature = currentMoreRegistrationSignature
    if lastMoreRegistrationSignature == nil {
      lastMoreRegistrationSignature = signature
    } else if lastMoreRegistrationSignature != signature {
      lastMoreRegistrationSignature = signature
      moreRegistrationVersion &+= 1
    }
    if !scope.isValidSession {
      moreReturnDestination = nil
    }
    let effectiveAttention = resolvedMoreAttentionEntry
    let effectiveStore = effectiveArchiveSearchStore
    let basePorts = morePorts ?? MoreHomePorts(display: MoreDisplaySettings(language: MoreStrings.current.language))
    let snapshot = basePorts.makeInputSnapshot(
      scope: scope,
      registrationVersion: moreRegistrationVersion,
      isSplit: isSplit,
      attentionEntry: effectiveAttention,
      archiveSearchStore: effectiveStore
    )
    moreCoordinator.syncInput(snapshot)
    bindSettingsHomeBridge()
  }

  private func bindSettingsHomeBridge() {
    guard let settingsHomeBridge else { return }
    if settingsHomeBridge.isSplit != isSplit { settingsHomeBridge.isSplit = isSplit }
    settingsHomeBridge.captureOrigin = { [weak store, weak moreCoordinator, weak liveArchiveSearchAssembler] generation in
      let tabId = store?.activeTab.rawValue
      let surfaceId: String?
      if let assembler = liveArchiveSearchAssembler {
        if assembler.searchStore.isArchiveSearchOpen {
          surfaceId = "archiveSearch"
        } else if let active = assembler.activeSurface {
          switch active {
          case .archive: surfaceId = "archive"
          case .globalSearch: surfaceId = "globalSearch"
          case .archivedFinished(let commodoreId): surfaceId = "archivedFinished:\(commodoreId)"
          }
        } else {
          surfaceId = nil
        }
      } else {
        surfaceId = nil
      }
      let destinationId = surfaceId ?? store?.selectedCommodoreId
      let splitSelectionId = moreCoordinator?.highlightedSplitRailKey
      let originId = surfaceId ?? tabId ?? "home"
      return SettingsReturnOrigin(
        id: originId,
        tabId: tabId,
        destinationId: destinationId,
        splitSelectionId: splitSelectionId,
        focusId: nil,
        visitGeneration: generation
      )
    }
    settingsHomeBridge.returnToSplitMenu = { [weak moreCoordinator] in
      moreCoordinator?.handleSplitSettingsBack()
    }
  }

  private func syncSplitArchiveSearchVisit(selection: MoreSelectionKey?) {
    guard isSplit, effectiveSnapshot.activeTab == .more, activeTaskForceVisit == nil, currentMoreSessionScope.isValidSession else {
      dismissSplitArchiveSearchVisitIfNeeded()
      return
    }
    guard !(isScopeAligned && store.isAttentionListOpen) else {
      dismissSplitArchiveSearchVisitIfNeeded()
      return
    }
    guard let assembler = liveArchiveSearchAssembler else { return }
    switch selection {
    case .card(MoreKeys.archive), .archiveSearch:
      _ = assembler.presentArchive(from: .more)
    case .card(MoreKeys.search):
      _ = assembler.presentGlobalSearch(from: .more)
    default:
      dismissSplitArchiveSearchVisitIfNeeded()
    }
  }

  private func dismissSplitArchiveSearchVisitIfNeeded() {
    guard let assembler = liveArchiveSearchAssembler,
          assembler.activeSurface != nil,
          assembler.coordinator.activeDestination == nil else {
      return
    }
    // Rail changes and unmounting are not Back. Do not reselect More over the new tab.
    moreCoordinator.clearReturnDestinationForResultNavigation()
    assembler.dismissOverlayForObjectiveOverlay()
  }

  private func handleMoreNavigation(_ target: MoreNavigationTarget) {
    guard isScopeAligned, currentMoreSessionScope.isValidSession else { return }
    let departure: ArchiveSearchDeparture = (moreReturnDestination == .more) ? .more : .home
    switch target {
    case .attention:
      resolvedMoreAttentionEntry?.openList()
    case .archive, .archiveSearch:
      // Archive-only search is entered and closed by the archive screen itself.
      _ = liveArchiveSearchAssembler?.presentArchive(from: departure)
    case .search:
      if let assembler = liveArchiveSearchAssembler {
        _ = assembler.presentGlobalSearch(from: departure)
      }
    case .commandBoard:
      morePorts?.commandBoard?.openBoard()
    case .settings(let sectionId):
      morePorts?.settings?.openSettings(sectionId)
    case .pluginDestination(let entryId, let theaterId, let commodoreId):
      morePorts?.onOpenPluginDestination?(entryId, theaterId, commodoreId)
    case .railTool(let entryId, let surfaceId):
      morePorts?.onOpenRailTool?(entryId, surfaceId)
    }
  }

  @ViewBuilder
  private func moreSplitDetailPane(
    _ request: MoreSplitContentRequest,
    attentionProjection: AttentionProjection
  ) -> some View {
    let strings = MoreStrings(language: request.language)
    if isScopeAligned && store.isAttentionListOpen {
      embeddedAttentionListPane(attentionProjection)
    } else {
      switch request.selection {
      case .archiveSearch, .card(MoreKeys.archive), .card(MoreKeys.search):
        // Home's single ArchiveSearchAssemblerOverlay occupies this pane, including results.
        EmptyView()
      case .card(MoreKeys.commandBoard):
        if let renderBoard = morePorts?.commandBoard?.renderSplit {
          renderBoard()
        } else {
          EmptyView()
        }
      case .card(MoreKeys.attention):
        // Initial split selection uses the same live rows without opening a second presentation.
        embeddedAttentionListPane(attentionProjection)
      case .card(let key) where key.hasPrefix("settings:"):
        let sectionId = String(key.dropFirst("settings:".count))
        if let renderSection = morePorts?.settings?.renderSplitSection {
          renderSection(sectionId, request.selectedCard?.title ?? strings.settingsTitle)
        } else {
          EmptyView()
        }
      case .card(let key) where key.hasPrefix("dest:"):
        let entryId = String(key.dropFirst("dest:".count))
        if let renderDest = morePorts?.renderSplitPluginDestination {
          renderDest(entryId)
        } else {
          EmptyView()
        }
      case .card(let key) where key.hasPrefix("rail:"):
        if let card = request.selectedCard,
           case .railTool(let entryId, let surfaceId, let toolScope) = card.kind,
           let renderTool = morePorts?.renderToolContent {
          renderTool(
            MoreActiveTool(
              cardKey: card.key,
              entryId: entryId,
              surfaceId: surfaceId,
              scope: toolScope,
              title: card.title,
              requiresFullAccess: card.requiresFullAccess
            )
          )
        } else {
          EmptyView()
        }
      default:
        EmptyView()
      }
    }
  }
}

/// Observes the Search team's live `ArchiveSearchHomeAssembler` & `ArchiveSearchStore` directly
/// so badge counts, nested archive search Back, global search Back, and result exit stay synchronized.
private struct MoreArchiveSearchAssemblerObserver: View {
  @ObservedObject var assembler: ArchiveSearchHomeAssembler
  @ObservedObject var store: ArchiveSearchStore
  let onAccessChanged: () -> Void
  let onBadgeCountChanged: (Int) -> Void
  let onArchiveSearchOpenChanged: (Bool) -> Void
  let onActiveSurfaceChanged: (ArchiveSearchHostSurface?) -> Void
  let onDestinationOpened: () -> Void

  var body: some View {
    Color.clear
      .frame(width: 0, height: 0)
      .onChange(of: store.accessContext.canReadAndAct) { _, _ in onAccessChanged() }
      .onChange(of: store.archiveBadgeCount, initial: true) { _, count in
        onBadgeCountChanged(count)
      }
      .onChange(of: store.isArchiveSearchOpen) { _, isOpen in
        onArchiveSearchOpenChanged(isOpen)
      }
      .onChange(of: assembler.activeSurface) { _, surface in
        onActiveSurfaceChanged(surface)
      }
      .onChange(of: assembler.coordinator.activeDestination) { _, destination in
        if destination != nil {
          onDestinationOpened()
        }
      }
  }
}
