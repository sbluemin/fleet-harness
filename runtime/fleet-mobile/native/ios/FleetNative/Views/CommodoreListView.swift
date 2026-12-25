import SwiftUI

struct CommodoreListView: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  var morePortsForSession: (@MainActor (ConsoleSessionHandle) -> MoreHomePorts?)? = nil
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  @StateObject private var objectiveRouter = ObjectiveOverlayRouter()

  private var objectivePushAnimation: Animation {
    (reduceMotion || appLightMotion)
      ? .linear(duration: MobileHomeMotionSpec.reducedFadeDuration)
      : .timingCurve(0.22, 1, 0.36, 1, duration: MobileHomeMotionSpec.pushDuration)
  }

  private func openObjective(commodoreId: String, objectiveId: String, session: ConsoleSessionHandle) {
    guard scenePhase == .active,
          session.isValid,
          session.accessGrade == .full,
          viewModel.rosterValidation?.phase == .verified,
          viewModel.session === session,
          viewModel.session?.sessionKey == session.sessionKey,
          viewModel.commodores.contains(where: { $0.commodoreId == commodoreId }) else { return }
    withAnimation(objectivePushAnimation) {
      objectiveRouter.openDirect(
        commodoreId: commodoreId,
        objectiveId: objectiveId,
        session: session,
        commodores: viewModel.commodores
      )
    }
  }

  var body: some View {
    if let session = viewModel.session, session.isValid {
      CommodoreSessionShell(
        viewModel: viewModel,
        session: session,
        objectiveRouter: objectiveRouter,
        morePortsForSession: morePortsForSession,
        openObjective: { commodoreId, objectiveId in
          openObjective(commodoreId: commodoreId, objectiveId: objectiveId, session: session)
        }
      )
      .background {
        if session.accessGrade == .full {
          PhoneObjectiveHandoffHost(session: session, viewModel: viewModel, store: session.conversationEvents.handoffs)
        }
      }
      .id(ObjectIdentifier(session))
      .onChange(of: viewModel.session?.sessionKey) { _, _ in
        objectiveRouter.revalidate(
          session: viewModel.session,
          commodores: viewModel.commodores,
          isRosterVerified: viewModel.rosterValidation?.phase == .verified
        )
      }
      .onChange(of: scenePhase, initial: true) { _, nextPhase in
        viewModel.handleScenePhaseChange(isActive: nextPhase == .active)
      }
      .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
        viewModel.handleScenePhaseChange(isActive: scenePhase == .active)
      }
      .modifier(ConversationForeground(session: session, viewModel: viewModel,
                                       validation: viewModel.rosterValidation, rows: viewModel.commodores))
      .sheet(isPresented: $viewModel.isConsoleManagerPresented) {
        ConnectView(viewModel: viewModel, isManagerSheet: true)
          .fleetDisplayEnvironment(viewModel.settingsEnvironment)
          .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(360), .large])
          .presentationDragIndicator(.visible)
      }
    }
  }

  private func conversationPreview(_ owner: CommodoreSummary) -> some View {
    ScrollView {
      VStack(spacing: 12) {
        if let error = viewModel.listError {
          Text(error).foregroundStyle(.red)
          Button(FleetAppLanguage.isKorean ? "다시 시도" : "Retry") { Task { await viewModel.refresh() } }
            .disabled(viewModel.isRefreshing)
        } else if let text = owner.last?.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          Text(FleetAppLanguage.isKorean ? "최근 메시지" : "Recent message").fleetText(.aux).foregroundStyle(.secondary)
          Text(verbatim: text).frame(maxWidth: .infinity, alignment: .leading)
        } else if viewModel.isRefreshing {
          ProgressView()
        } else {
          Text(FleetAppLanguage.isKorean ? "아직 대화가 없습니다." : "No messages yet.").foregroundStyle(.secondary)
        }
      }
      .padding(20)
    }
    .refreshable { await viewModel.refresh() }
  }
}

private struct CommodoreSessionShell: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  let session: ConsoleSessionHandle
  @ObservedObject var objectiveRouter: ObjectiveOverlayRouter
  let morePortsForSession: (@MainActor (ConsoleSessionHandle) -> MoreHomePorts?)?
  let openObjective: (_ commodoreId: String, _ objectiveId: String) -> Void

  @Environment(\.scenePhase) private var scenePhase
  @State private var windowFocused = false
  @StateObject private var taskForce: TaskForceConnection
  @StateObject private var admiralStore: AdmiralStore
  @ObservedObject private var settingsEnvironment: SettingsSessionEnvironment
  @ObservedObject private var rootCoordinator: SettingsCoordinator
  @ObservedObject private var displayStore: DisplaySettingsStore
  @ObservedObject private var homeBridge: SettingsHomeBridge
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

  init(
    viewModel: ConsoleSessionViewModel,
    session: ConsoleSessionHandle,
    objectiveRouter: ObjectiveOverlayRouter,
    morePortsForSession: (@MainActor (ConsoleSessionHandle) -> MoreHomePorts?)?,
    openObjective: @escaping (_ commodoreId: String, _ objectiveId: String) -> Void
  ) {
    self.viewModel = viewModel
    self.session = session
    self.objectiveRouter = objectiveRouter
    self.morePortsForSession = morePortsForSession
    self.openObjective = openObjective
    self.settingsEnvironment = viewModel.settingsEnvironment
    self.rootCoordinator = viewModel.settingsEnvironment.rootCoordinator
    self.displayStore = viewModel.settingsEnvironment.displayStore
    self.homeBridge = viewModel.settingsEnvironment.homeBridge
    _admiralStore = StateObject(wrappedValue: AdmiralStore(session: session))
    _taskForce = StateObject(
      wrappedValue: TaskForceConnection(
        session: session,
        isAuthorized: { [weak viewModel] in
          guard let viewModel else { return false }
          return viewModel.session === session
            && viewModel.session?.sessionKey == session.sessionKey
            && session.isValid
            && session.accessGrade == .full
            && viewModel.rosterValidation?.phase == .verified
            && !viewModel.isConsoleManagerPresented
        }
      )
    )
  }

  private func settingsConsoleSummary(_ console: MobileHomeConsoleInfo) -> SettingsConsoleSummary {
    let entry = viewModel.consoles.first { $0.id == session.activeConsoleId }
    let status: SettingsConsoleStatus = (console.status == .connected) ? .connected : .reconnecting
    let grade: SettingsAccessGrade? = console.accessGrade.map { $0 == .full ? .full : .monitoring }
    return SettingsConsoleSummary(
      id: session.activeConsoleId,
      name: console.label,
      detail: nil,
      monogram: entry?.monogram,
      toneIndex: entry?.toneIndex ?? 0,
      status: status,
      accessGrade: grade
    )
  }

  private var isTaskForceActive: Bool {
    scenePhase == .active
      && viewModel.session === session
      && viewModel.session?.sessionKey == session.sessionKey
      && session.isValid
      && session.accessGrade == .full
      && viewModel.rosterValidation?.phase == .verified
      && !viewModel.isConsoleManagerPresented
  }

  var body: some View {
    let scope = MobileHomeScopeKey(activeConsoleId: session.activeConsoleId, accountKey: session.accountKey)
    let console = MobileHomeConsoleInfo(
      id: scope.activeConsoleId,
      label: viewModel.consoles.first { $0.id == scope.activeConsoleId }?.label
        ?? viewModel.connectedEndpoint?.label ?? ConnectionStrings.current.consolesTitle,
      status: viewModel.listError == nil ? .connected : .error,
      accessGrade: viewModel.accessGrade,
      lastUpdatedAt: viewModel.lastUpdatedAt
    )
    let isReducedMotion = displayStore.motionState(systemReduceMotion: systemReduceMotion).isReducedMotion
    ArchiveSearchSessionHost(
      viewModel: viewModel,
      objectiveStore: viewModel.objectiveStore,
      isWindowFocused: windowFocused
    ) { assembler in
      MobileHomeRootView(
        scopeKey: scope,
        session: session,
        console: console,
        commodores: viewModel.commodores,
        isLoading: viewModel.isRefreshing && viewModel.commodores.isEmpty,
        isRefreshing: viewModel.isRefreshing,
        errorMessage: viewModel.listError,
        isRosterVerified: viewModel.rosterValidation?.phase == .verified,
        avatarBook: viewModel.avatarBook,
        objectiveStore: viewModel.objectiveStore,
        objectiveRouter: objectiveRouter,
        archiveSearchAssembler: assembler,
        attentionStore: viewModel.attentionStore,
        morePorts: morePortsForSession?(session),
        taskForce: taskForce,
        admiralStore: session.accessGrade == .full ? admiralStore : nil,
        admiralEnabled: session.accessGrade == .full && displayStore.admiralEnabled,
        onOpenObjective: openObjective,
        settingsHomeBridge: homeBridge,
        settingsCallbackVersion: rootCoordinator.visitVersion,
        openConsoleManager: viewModel.openConsoleManager,
        onRefresh: { await viewModel.refresh() },
        avatar: { commodore in
          CommodoreAvatar(commodore: commodore, avatarBook: viewModel.avatarBook)
        },
        conversationContent: { consoleId, commodoreId, _, request in
          if consoleId == viewModel.activeConsoleId, session.isValid,
             let owner = viewModel.commodores.first(where: { $0.id == commodoreId }) {
            let tone = MongleSpec.shared.map { spec in
              let look = spec.resolveLook(forCommodoreId: commodoreId, in: viewModel.avatarBook)
              return look.tone ?? spec.preset(forBase: look.base).tone
            }
            CommodoreConversationLinkHost(
              consoleId: consoleId,
              commodoreId: commodoreId,
              session: session,
              commodoreName: owner.displayName,
              tone: tone,
              onOpenObjective: { objectiveId in
                openObjective(commodoreId, objectiveId)
              },
              attentionStore: viewModel.attentionStore,
              ownerRequest: request,
              objectiveStore: viewModel.objectiveStore,
              archiveSearchStore: assembler?.searchStore
            ).id(commodoreId)
          }
        }
      )
      .environment(\.commodoreDetailAvatarBook, viewModel.loadedAvatarBook)
      .environment(\.commodoreSidebar, CommodoreSidebarPort(
        state: viewModel.sidebar,
        canEdit: viewModel.canWrite,
        isBusy: viewModel.isSavingSidebar,
        failure: viewModel.sidebarError,
        run: { [viewModel] command in viewModel.updateSidebar(command) },
        clearFailure: { [viewModel] in viewModel.sidebarError = nil }
      ))
      .environment(\.commodoreAvatarBookSaved, { [viewModel, session] book in
        viewModel.applyAvatarBook(book, from: session)
      })
      .environment(\.objectiveReferenceModes, session.referenceModes)
      .environment(\.remoteControlCovered, rootCoordinator.isOpen || viewModel.isConsoleManagerPresented)
      .disabled(rootCoordinator.isOpen)
      .allowsHitTesting(!rootCoordinator.isOpen)
      .accessibilityHidden(rootCoordinator.isOpen)
      .overlay {
        if rootCoordinator.isOpen {
          settingsEnvironment.moreProvider.makeRootView(
            consoleSummary: settingsConsoleSummary(console),
            onOpenConsoleManager: viewModel.openConsoleManager,
            onExitSettings: { _ in }
          )
          .transition(isReducedMotion ? .identity : .move(edge: .trailing))
        }
      }
      .animation(isReducedMotion ? nil : .snappy(duration: 0.24), value: rootCoordinator.isOpen)
    }
    .background(ArchiveWindowFocus(focused: $windowFocused))
    .id(scope)
    .onChange(of: isTaskForceActive, initial: true) { _, active in
      taskForce.setActive(active)
    }
    .onChange(of: displayStore.admiralExperiment) { _, on in
      if on == false { admiralStore.discardLocalWork() }
    }
    .onChange(of: displayStore.admiralEnabled && session.accessGrade == .full && isTaskForceActive, initial: true) { _, active in
      admiralStore.setEnabled(active)
    }
    .onDisappear {
      taskForce.setActive(false)
    }
  }
}

private struct CommodoreConversationLinkHost: View {
  let consoleId: String
  let commodoreId: String
  let session: ConsoleSessionHandle
  let commodoreName: String
  let tone: String?
  let onOpenObjective: (_ objectiveId: String) -> Void
  let attentionStore: AttentionStore?
  let ownerRequest: Binding<OwnerConversationRequest?>
  let objectiveStore: ObjectiveBrowserStore?
  let archiveSearchStore: ArchiveSearchStore?

  var body: some View {
    if let archiveSearchStore {
      ObservedArchiveConversationLinkHost(
        consoleId: consoleId,
        commodoreId: commodoreId,
        session: session,
        commodoreName: commodoreName,
        tone: tone,
        onOpenObjective: onOpenObjective,
        attentionStore: attentionStore,
        ownerRequest: ownerRequest,
        objectiveStore: objectiveStore,
        archiveSearchStore: archiveSearchStore
      )
    } else {
      CommodoreConversationView(
        consoleId: consoleId,
        commodoreId: commodoreId,
        session: session,
        commodoreName: commodoreName,
        tone: tone,
        onOpenObjective: onOpenObjective,
        attentionStore: attentionStore,
        ownerRequest: ownerRequest,
        ownerObjectiveIds: {
          CommodoreObjectiveLinkIndex.objectiveIds(
            commodoreId: commodoreId,
            objectiveStore: objectiveStore,
            archiveData: nil
          )
        },
        resolveObjective: { objectiveId in
          CommodoreObjectiveLinkIndex.preview(
            commodoreId: commodoreId,
            objectiveId: objectiveId,
            objectiveStore: objectiveStore,
            archiveData: nil
          )
        },
        objectiveStore: objectiveStore
      )
    }
  }
}

private struct ObservedArchiveConversationLinkHost: View {
  let consoleId: String
  let commodoreId: String
  let session: ConsoleSessionHandle
  let commodoreName: String
  let tone: String?
  let onOpenObjective: (_ objectiveId: String) -> Void
  let attentionStore: AttentionStore?
  let ownerRequest: Binding<OwnerConversationRequest?>
  let objectiveStore: ObjectiveBrowserStore?
  @ObservedObject var archiveSearchStore: ArchiveSearchStore

  var body: some View {
    let archiveData = archiveSearchStore.data
    CommodoreConversationView(
      consoleId: consoleId,
      commodoreId: commodoreId,
      session: session,
      commodoreName: commodoreName,
      tone: tone,
      onOpenObjective: onOpenObjective,
      attentionStore: attentionStore,
      ownerRequest: ownerRequest,
      ownerObjectiveIds: {
        CommodoreObjectiveLinkIndex.objectiveIds(
          commodoreId: commodoreId,
          objectiveStore: objectiveStore,
          archiveData: archiveSearchStore.data
        )
      },
      resolveObjective: { objectiveId in
        CommodoreObjectiveLinkIndex.preview(
          commodoreId: commodoreId,
          objectiveId: objectiveId,
          objectiveStore: objectiveStore,
          archiveData: archiveData
        )
      },
      objectiveStore: objectiveStore
    )
  }
}

@MainActor
enum CommodoreObjectiveLinkIndex {
  static func objectiveIds(
    commodoreId: String,
    objectiveStore: ObjectiveBrowserStore?,
    archiveData: ArchiveSearchDataInput?
  ) -> Set<String> {
    var ids = Set(objectiveStore?.objectivesByCommodore[commodoreId]?.map(\.id) ?? [])
    if let entries = archiveData?.archiveSnapshot?.entries {
      for entry in entries where entry.commodoreId == commodoreId {
        ids.insert(entry.rootObjectiveId)
      }
    }
    if let finished = archiveData?.archivedFinishedByCommodore[commodoreId] {
      for item in finished where item.commodoreId == commodoreId {
        ids.insert(item.objectiveId)
      }
    }
    return ids
  }

  static func owns(
    commodoreId: String,
    objectiveId: String,
    objectiveStore: ObjectiveBrowserStore?,
    archiveData: ArchiveSearchDataInput?
  ) -> Bool {
    if objectiveStore?.objective(for: ObjectiveTargetKey(commodoreId: commodoreId, objectiveId: objectiveId)) != nil {
      return true
    }
    if archiveData?.archiveSnapshot?.entries.contains(where: {
      $0.commodoreId == commodoreId && $0.rootObjectiveId == objectiveId
    }) == true {
      return true
    }
    return archiveData?.archivedFinishedByCommodore[commodoreId]?.contains(where: {
      $0.commodoreId == commodoreId && $0.objectiveId == objectiveId
    }) == true
  }

  static func preview(
    commodoreId: String,
    objectiveId: String,
    objectiveStore: ObjectiveBrowserStore?,
    archiveData: ArchiveSearchDataInput?
  ) -> ObjectiveLinkPreview? {
    if let item = objectiveStore?.objectivesByCommodore[commodoreId]?.first(where: { $0.id == objectiveId }) {
      return ObjectiveLinkPreview(title: item.title, subtitle: nil, badge: nil, executionMode: item.executionMode)
    }
    if let finished = archiveData?.archivedFinishedByCommodore[commodoreId]?.first(where: {
      $0.commodoreId == commodoreId && $0.objectiveId == objectiveId
    }) {
      return ObjectiveLinkPreview(title: finished.title, subtitle: nil, badge: nil, executionMode: finished.executionMode)
    }
    if let entry = archiveData?.archiveSnapshot?.entries.first(where: {
      $0.commodoreId == commodoreId && $0.rootObjectiveId == objectiveId
    }) {
      return ObjectiveLinkPreview(title: entry.title, subtitle: nil, badge: nil, executionMode: entry.executionMode)
    }
    return nil
  }
}

private struct CommodoreAvatar: View {
  @Environment(\.attentionCounts) private var counts
  let commodore: CommodoreSummary
  let avatarBook: [String: MongleLook]

  var body: some View {
    MongleAvatarView(input: avatarInput)
  }

  private var avatarInput: MongleAvatarInput {
    let role = "commodore"
    let state = counts.avatarState(for: commodore)
    if let spec = MongleSpec.shared {
      let look = spec.resolveLook(forCommodoreId: commodore.commodoreId, in: avatarBook)
      let preset = spec.preset(forBase: look.base)
      let activity = spec.activityName(for: commodore.run, isQuaker: preset.morph > 0)
      return MongleAvatarInput(
        baseId: look.base,
        tone: look.tone,
        role: role,
        state: state,
        activity: state == "running" ? activity : nil,
        size: 44
      )
    }
    return MongleAvatarInput(
      baseId: 1,
      tone: nil,
      role: role,
      state: state,
      activity: nil,
      size: 44
    )
  }
}
