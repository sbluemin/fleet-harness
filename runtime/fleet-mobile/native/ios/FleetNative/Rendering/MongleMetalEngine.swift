import Foundation
import Metal
import QuartzCore

struct MonglePipelines: @unchecked Sendable {
  let mongle: MTLRenderPipelineState
  let quaker: MTLRenderPipelineState
}

@MainActor
final class MongleMetalEngine: ObservableObject {
  enum State {
    case idle
    case compiling
    case ready(MonglePipelines)
    case failed
  }

  static let shared = MongleMetalEngine()

  let device: MTLDevice?
  let commandQueue: MTLCommandQueue?
  let clockOrigin: CFTimeInterval = CACurrentMediaTime()

  @Published private(set) var state: State = .idle

  private init() {
    let dev = MTLCreateSystemDefaultDevice()
    self.device = dev
    self.commandQueue = dev?.makeCommandQueue()
  }

  func ensureCompiled() {
    guard case .idle = state else { return }
    guard let device, commandQueue != nil else {
      state = .failed
      return
    }
    guard let source = Self.loadShaderSource() else {
      state = .failed
      return
    }

    state = .compiling
    Task.detached(priority: .userInitiated) {
      let result = Self.compilePipelines(device: device, source: source)
      await MainActor.run {
        if let result {
          self.state = .ready(result)
        } else {
          self.state = .failed
        }
      }
    }
  }

  func pipeline(isQuaker: Bool) -> MTLRenderPipelineState? {
    guard case .ready(let pipelines) = state else { return nil }
    return isQuaker ? pipelines.quaker : pipelines.mongle
  }

  private nonisolated static func loadShaderSource(bundle: Bundle = .main) -> String? {
    let url =
      bundle.url(forResource: "mongle", withExtension: "msl", subdirectory: "Mongle")
      ?? bundle.url(forResource: "mongle", withExtension: "msl")
    guard let url else { return nil }
    return try? String(contentsOf: url, encoding: .utf8)
  }

  private nonisolated static func compilePipelines(device: MTLDevice, source: String) -> MonglePipelines? {
    guard
      let mongle = buildPipeline(device: device, source: source, isQuaker: 0),
      let quaker = buildPipeline(device: device, source: source, isQuaker: 1)
    else {
      return nil
    }
    return MonglePipelines(mongle: mongle, quaker: quaker)
  }

  private nonisolated static func buildPipeline(
    device: MTLDevice,
    source: String,
    isQuaker: Int
  ) -> MTLRenderPipelineState? {
    let options = MTLCompileOptions()
    options.preprocessorMacros = ["IS_QUAKER": isQuaker as NSNumber]
    options.fastMathEnabled = false

    guard
      let library = try? device.makeLibrary(source: source, options: options),
      let vertexFunction = library.makeFunction(name: "vertexMain"),
      let fragmentFunction = library.makeFunction(name: "fragmentMain")
    else {
      return nil
    }

    let descriptor = MTLRenderPipelineDescriptor()
    descriptor.vertexFunction = vertexFunction
    descriptor.fragmentFunction = fragmentFunction

    guard let colorAttachment = descriptor.colorAttachments[0] else {
      return nil
    }
    colorAttachment.pixelFormat = .bgra8Unorm
    // Fragment outputs non-linear straight RGBA; multiply RGB by alpha when writing into transparent CAMetalLayer.
    colorAttachment.isBlendingEnabled = true
    colorAttachment.rgbBlendOperation = .add
    colorAttachment.alphaBlendOperation = .add
    colorAttachment.sourceRGBBlendFactor = .sourceAlpha
    colorAttachment.destinationRGBBlendFactor = .oneMinusSourceAlpha
    colorAttachment.sourceAlphaBlendFactor = .one
    colorAttachment.destinationAlphaBlendFactor = .oneMinusSourceAlpha

    return try? device.makeRenderPipelineState(descriptor: descriptor)
  }
}
