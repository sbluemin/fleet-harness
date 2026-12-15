import SwiftUI

struct CommodoreListView: View {
  @ObservedObject var viewModel: ConsoleSessionViewModel
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @StateObject private var objectiveRouter = ObjectiveOverlayRouter()

  private var objectivePushAnimation: Animation {
    reduceMotion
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
        openObjective: { commodoreId, objectiveId in
          openObjective(commodoreId: commodoreId, objectiveId: objectiveId, session: session)
        }
      )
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
          Button("다시 시도") { Task { await viewModel.refresh() } }
            .disabled(viewModel.isRefreshing)
        } else if let text = owner.last?.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          Text("최근 메시지").font(.caption).foregroundStyle(.secondary)
          Text(verbatim: text).frame(maxWidth: .infinity, alignment: .leading)
        } else if viewModel.isRefreshing {
          ProgressView()
        } else {
          Text("아직 대화가 없습니다.").foregroundStyle(.secondary)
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
  let openObjective: (_ commodoreId: String, _ objectiveId: String) -> Void

  @Environment(\.scenePhase) private var scenePhase
  @State private var windowFocused = false
  @StateObject private var taskForce: TaskForceConnection

  init(
    viewModel: ConsoleSessionViewModel,
    session: ConsoleSessionHandle,
    objectiveRouter: ObjectiveOverlayRouter,
    openObjective: @escaping (_ commodoreId: String, _ objectiveId: String) -> Void
  ) {
    self.viewModel = viewModel
    self.session = session
    self.objectiveRouter = objectiveRouter
    self.openObjective = openObjective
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
        taskForce: taskForce,
        onOpenObjective: openObjective,
        openConsoleManager: viewModel.openConsoleManager,
        onRefresh: { await viewModel.refresh() },
        avatar: { commodore in
          CommodoreAvatar(commodore: commodore, avatarBook: viewModel.avatarBook).equatable()
        },
        conversationContent: { consoleId, commodoreId, _ in
          if consoleId == viewModel.activeConsoleId, session.isValid,
             let owner = viewModel.commodores.first(where: { $0.id == commodoreId }) {
            let tone = MongleSpec.shared.map { spec in
              let look = spec.resolveLook(forCommodoreId: commodoreId, in: viewModel.avatarBook)
              return look.tone ?? spec.preset(forBase: look.base).tone
            }
            CommodoreConversationView(
              consoleId: consoleId, commodoreId: commodoreId,
              session: session, commodoreName: owner.displayName, tone: tone,
              onOpenObjective: { objectiveId in
                openObjective(commodoreId, objectiveId)
              },
              attentionStore: viewModel.attentionStore
            ).id(commodoreId)
          }
        }
      )
    }
    .background(ArchiveWindowFocus(focused: $windowFocused))
    .id(scope)
    .onChange(of: isTaskForceActive, initial: true) { _, active in
      taskForce.setActive(active)
    }
    .onDisappear {
      taskForce.setActive(false)
    }
  }
}

private struct CommodoreAvatar: View, Equatable {
  let commodore: CommodoreSummary
  let avatarBook: [String: MongleLook]

  var body: some View {
    MongleAvatarView(input: avatarInput)
  }

  private var avatarInput: MongleAvatarInput {
    let role = "commodore"
    if let spec = MongleSpec.shared {
      let look = spec.resolveLook(forCommodoreId: commodore.commodoreId, in: avatarBook)
      let preset = spec.preset(forBase: look.base)
      let state = spec.stateName(for: commodore.run.phase)
      let activity = spec.activityName(for: commodore.run, isQuaker: preset.morph > 0)
      return MongleAvatarInput(
        baseId: look.base,
        tone: look.tone,
        role: role,
        state: state,
        activity: activity,
        size: 44
      )
    }
    return MongleAvatarInput(
      baseId: 1,
      tone: nil,
      role: role,
      state: commodore.run.phase == "turn" ? "running" : (commodore.run.phase == "error" || commodore.run.phase == "retrying" ? "error" : "idle"),
      activity: nil,
      size: 44
    )
  }
}
