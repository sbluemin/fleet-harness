import MetalKit
import QuartzCore
import SwiftUI
import UIKit

struct MongleAvatarInput: Equatable {
  let baseId: Int
  let tone: String?
  let role: String
  let state: String
  let activity: String?
  let size: CGFloat
  var isStatic: Bool = false
}

extension EnvironmentValues {
  /// Lists draw a still portrait; only whoever is at work moves.
  @Entry var fleetStillAvatars = false
}

struct MongleAvatarView: View {
  let input: MongleAvatarInput
  @Environment(\.fleetStillAvatars) private var still

  @ObservedObject private var engine = MongleMetalEngine.shared
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme

  @State private var isVisible = false
  @State private var hasDrawnFirstFrame = false

  private var spec: MongleSpec? { MongleSpec.shared }
  private var drawn: MongleAvatarInput {
    var next = input
    if still { next.isStatic = true }
    return next
  }

  private var fallbackColor: Color {
    guard let spec else { return .accentColor }
    let preset = spec.preset(forBase: input.baseId)
    let rgb = spec.resolveColor(preset: preset, tone: input.tone, role: input.role)
    return Color(red: Double(rgb.x), green: Double(rgb.y), blue: Double(rgb.z))
  }

  private var isPipelineReady: Bool {
    if case .ready = engine.state { return true }
    return false
  }

  var body: some View {
    ZStack {
      if !isPipelineReady || !hasDrawnFirstFrame || spec == nil {
        MongleFallbackAvatar(color: fallbackColor, size: input.size, showStar: input.role == "commodore")
      }

      if let spec, isPipelineReady {
        MongleMetalRepresentable(
          spec: spec,
          input: drawn,
          isLightBg: colorScheme == .light,
          reduceMotion: reduceMotion,
          isActive: isVisible && scenePhase == .active,
          onFirstFrame: {
            if !hasDrawnFirstFrame {
              hasDrawnFirstFrame = true
            }
          }
        )
      }
    }
    .frame(width: input.size, height: input.size)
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

private struct MongleFallbackAvatar: View {
  let color: Color
  let size: CGFloat
  let showStar: Bool

  var body: some View {
    ZStack(alignment: .topLeading) {
      Circle()
        .fill(
          RadialGradient(
            colors: [color.opacity(0.95), color.opacity(0.75)],
            center: .init(x: 0.35, y: 0.3),
            startRadius: 2,
            endRadius: size * 0.55
          )
        )
        .overlay(
          Circle()
            .strokeBorder(Color.white.opacity(0.22), lineWidth: 1)
        )

      if showStar {
        Image(systemName: "star.fill")
          .font(.system(size: max(8, size * 0.24)))
          .foregroundStyle(Color(red: 0.96, green: 0.78, blue: 0.32))
          .shadow(color: .black.opacity(0.25), radius: 1, x: 0, y: 1)
          .offset(x: 1, y: 1)
      }
    }
    .frame(width: size * 0.78, height: size * 0.78)
  }
}

private final class MongleMTKView: MTKView {
  var onWindowChange: ((Bool) -> Void)?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    let attached = window != nil
    if !attached {
      isPaused = true
    }
    onWindowChange?(attached)
  }
}

private struct MongleMetalRepresentable: UIViewRepresentable {
  let spec: MongleSpec
  let input: MongleAvatarInput
  let isLightBg: Bool
  let reduceMotion: Bool
  let isActive: Bool
  let onFirstFrame: () -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(spec: spec, input: input, onFirstFrame: onFirstFrame)
  }

  func makeUIView(context: Context) -> MongleMTKView {
    let view = MongleMTKView(frame: CGRect(x: 0, y: 0, width: input.size, height: input.size), device: MongleMetalEngine.shared.device)
    view.isOpaque = false
    view.backgroundColor = .clear
    view.layer.isOpaque = false
    view.colorPixelFormat = .bgra8Unorm
    view.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    view.framebufferOnly = true
    view.autoResizeDrawable = false
    view.isPaused = true
    view.enableSetNeedsDisplay = false
    view.delegate = context.coordinator

    context.coordinator.attach(view: view)
    view.onWindowChange = { [weak coordinator = context.coordinator] attached in
      coordinator?.setWindowAttached(attached)
    }

    context.coordinator.update(
      input: input,
      isLightBg: isLightBg,
      reduceMotion: reduceMotion,
      isActive: isActive
    )
    return view
  }

  func updateUIView(_ uiView: MongleMTKView, context: Context) {
    context.coordinator.update(
      input: input,
      isLightBg: isLightBg,
      reduceMotion: reduceMotion,
      isActive: isActive
    )
  }

  static func dismantleUIView(_ uiView: MongleMTKView, coordinator: Coordinator) {
    uiView.isPaused = true
    uiView.delegate = nil
    coordinator.teardown()
  }

  @MainActor
  final class Coordinator: NSObject, MTKViewDelegate {
    private let spec: MongleSpec
    private let onFirstFrame: () -> Void
    private weak var view: MongleMTKView?

    private var input: MongleAvatarInput
    private var isLightBg = false
    private var reduceMotion = false
    private var isActive = false
    private var isWindowAttached = false
    private var reportedFirstFrame = false
    private var needsStaticRedraw = false

    // Activity settling state (mirrors `useSettledActivity` in mongle-avatar.tsx).
    private var settledActivity: String?
    private var targetActivity: String?
    private var activityShownAt: CFTimeInterval = CACurrentMediaTime()
    private var settleTimer: Timer?

    // 380ms pose/prop/badge transition state (mirrors `mongle-3d-renderer.ts`).
    private var currentState: String
    private var currentActivity: String?
    private var prevState: String
    private var prevActivity: String?
    private var transStartedAt: CFTimeInterval = 0
    private var transProgress: Double = 1.0

    init(spec: MongleSpec, input: MongleAvatarInput, onFirstFrame: @escaping () -> Void) {
      self.spec = spec
      self.input = input
      self.onFirstFrame = onFirstFrame
      let suppressActivity = input.size <= 12
      let initialActivity = (input.state == "running" && !suppressActivity) ? input.activity : nil
      self.settledActivity = initialActivity
      self.targetActivity = initialActivity
      self.currentState = input.state
      self.currentActivity = initialActivity
      self.prevState = input.state
      self.prevActivity = initialActivity
      super.init()
    }

    func attach(view: MongleMTKView) {
      self.view = view
      self.isWindowAttached = view.window != nil
      updateDrawableSize()
    }

    func setWindowAttached(_ attached: Bool) {
      guard isWindowAttached != attached else { return }
      isWindowAttached = attached
      syncPlaybackState(forceStaticRedraw: attached)
    }

    func teardown() {
      settleTimer?.invalidate()
      settleTimer = nil
      view?.isPaused = true
    }

    func update(input: MongleAvatarInput, isLightBg: Bool, reduceMotion: Bool, isActive: Bool) {
      let visualChanged =
        self.input != input
        || self.isLightBg != isLightBg
        || self.reduceMotion != reduceMotion
      let sizeChanged = self.input.size != input.size

      self.input = input
      self.isLightBg = isLightBg
      self.reduceMotion = reduceMotion
      self.isActive = isActive

      updateSettledActivity(running: input.state == "running", target: effectiveTargetActivity(for: input))
      syncPoseTransition(nextState: input.state, nextActivity: settledActivity)

      if sizeChanged {
        updateDrawableSize()
      }
      syncPlaybackState(forceStaticRedraw: visualChanged)
    }

    private func effectiveTargetActivity(for input: MongleAvatarInput) -> String? {
      if input.size <= 12 {
        return nil
      }
      return input.activity
    }

    private func updateSettledActivity(running: Bool, target: String?) {
      targetActivity = running ? target : nil

      if !running {
        settleTimer?.invalidate()
        settleTimer = nil
        if settledActivity != nil {
          settledActivity = nil
          activityShownAt = CACurrentMediaTime()
        }
        return
      }

      if settledActivity == target {
        settleTimer?.invalidate()
        settleTimer = nil
        return
      }

      if settledActivity == nil && target != nil {
        settleTimer?.invalidate()
        settleTimer = nil
        settledActivity = target
        activityShownAt = CACurrentMediaTime()
        return
      }

      if settleTimer != nil { return }

      let preset = spec.preset(forBase: input.baseId)
      let cycleSec = (spec.cycleDurationMs(for: settledActivity) * preset.tempo) / 1000.0
      let holdSec = spec.holdMs / 1000.0
      let now = CACurrentMediaTime()
      let elapsed = max(holdSec, now - activityShownAt)
      let nextAt = activityShownAt + ceil(elapsed / max(cycleSec, 0.05)) * cycleSec
      let delay = max(0, nextAt - now)

      settleTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
        Task { @MainActor [weak self] in
          guard let self else { return }
          self.settleTimer = nil
          let next = self.input.state == "running" ? self.targetActivity : nil
          if self.settledActivity != next {
            self.settledActivity = next
            self.activityShownAt = CACurrentMediaTime()
            self.syncPoseTransition(nextState: self.input.state, nextActivity: next)
            self.syncPlaybackState(forceStaticRedraw: true)
          }
        }
      }
    }

    private func syncPoseTransition(nextState: String, nextActivity: String?) {
      guard nextState != currentState || nextActivity != currentActivity else { return }
      if reduceMotion || input.isStatic {
        prevState = nextState
        prevActivity = nextActivity
        currentState = nextState
        currentActivity = nextActivity
        transProgress = 1.0
        return
      }
      prevState = currentState
      prevActivity = currentActivity
      currentState = nextState
      currentActivity = nextActivity
      transStartedAt = CACurrentMediaTime()
      transProgress = 0.0
    }

    private func updateDrawableSize() {
      guard let view else { return }
      let screenScale = min(view.window?.screen.scale ?? UIScreen.main.scale, 2.5)
      let target = ceil(max(12.0, input.size) * screenScale)
      let clamped: CGFloat
      if input.size <= 24 {
        clamped = min(max(target, 56), 72)
      } else if input.size <= 48 {
        clamped = min(max(target, 84), 128)
      } else {
        clamped = min(max(target, 144), CGFloat(spec.maxSize))
      }
      let finalSize = min(clamped, CGFloat(spec.maxSize))
      let next = CGSize(width: finalSize, height: finalSize)
      if view.drawableSize != next {
        view.drawableSize = next
      }
    }

    private func syncPlaybackState(forceStaticRedraw: Bool) {
      // A hidden row can change appearance before its next visible frame.
      if forceStaticRedraw { needsStaticRedraw = true }
      guard let view else { return }
      let canRender = isActive && isWindowAttached && MongleMetalEngine.shared.pipeline(isQuaker: false) != nil
      guard canRender else {
        view.isPaused = true
        return
      }

      if reduceMotion || input.isStatic || currentState == "fresh" {
        view.enableSetNeedsDisplay = true
        view.isPaused = true
        if needsStaticRedraw || !reportedFirstFrame {
          view.setNeedsDisplay()
        }
      } else {
        view.enableSetNeedsDisplay = false
        let activePose = currentState == "running" || currentState == "error" || currentState == "awaiting" || currentState == "decision" || currentState == "review" || transProgress < 1.0
        view.preferredFramesPerSecond = activePose ? 30 : 15
        view.isPaused = false
      }
    }

    nonisolated func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    nonisolated func draw(in view: MTKView) {
      MainActor.assumeIsolated {
        drawOnMain(in: view)
      }
    }

    private func drawOnMain(in view: MTKView) {
      guard isActive, isWindowAttached else {
        view.isPaused = true
        return
      }

      let preset = spec.preset(forBase: input.baseId)
      let isQuaker = preset.morph > 0
      guard
        let queue = MongleMetalEngine.shared.commandQueue,
        let pipeline = MongleMetalEngine.shared.pipeline(isQuaker: isQuaker),
        let passDescriptor = view.currentRenderPassDescriptor,
        let drawable = view.currentDrawable,
        let commandBuffer = queue.makeCommandBuffer(),
        let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: passDescriptor)
      else {
        return
      }

      let now = CACurrentMediaTime()
      let frozen = reduceMotion || input.isStatic || currentState == "fresh"
      var finishedTransition = false
      if !frozen && transProgress < 1.0 {
        let durationSec = max(spec.transitionMs / 1000.0, 0.001)
        transProgress = min(1.0, (now - transStartedAt) / durationSec)
        if transProgress >= 1.0 {
          prevState = currentState
          prevActivity = currentActivity
          finishedTransition = true
        }
      }

      let stateCode = spec.stateCode(currentState)
      let activityCode = spec.activityCode(currentActivity)
      let transBlend: Float = frozen ? 1.0 : Float(transProgress)
      let prevStateCode: Int32 = transBlend >= 1.0 ? stateCode : spec.stateCode(prevState)
      let prevActivityCode: Int32 = transBlend >= 1.0 ? activityCode : spec.activityCode(prevActivity)

      var uniforms = MongleUniforms(
        uTime: frozen ? 0.0 : Float(now - MongleMetalEngine.shared.clockOrigin),
        uTempo: Float(preset.tempo),
        uPhase: Float(preset.phase),
        uFuzz: spec.fuzz,
        uYaw: spec.yaw,
        uPitch: spec.pitch,
        uShape: Int32(preset.shape),
        uQuaker: Int32(preset.morph),
        uState: stateCode,
        uActivity: activityCode,
        uPrevState: prevStateCode,
        uPrevActivity: prevActivityCode,
        uRole: spec.roleCode(input.role),
        uMini: input.size <= 12 ? 1 : 0,
        uStatic: frozen ? 1 : 0,
        uLightBg: isLightBg ? 1 : 0,
        uBaseCol: spec.resolveColor(preset: preset, tone: input.tone, role: input.role),
        uFragOffset: SIMD2<Float>(0, Float(spec.maxSize)),
        uLoopZero: 0,
        uTransBlend: transBlend
      )

      encoder.setRenderPipelineState(pipeline)
      encoder.setVertexBytes(&uniforms, length: MemoryLayout<MongleUniforms>.stride, index: 0)
      encoder.setFragmentBytes(&uniforms, length: MemoryLayout<MongleUniforms>.stride, index: 0)
      encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
      encoder.endEncoding()

      commandBuffer.present(drawable)
      commandBuffer.commit()
      needsStaticRedraw = false

      if finishedTransition {
        syncPlaybackState(forceStaticRedraw: false)
      }

      if !reportedFirstFrame {
        reportedFirstFrame = true
        onFirstFrame()
      }
    }
  }
}
