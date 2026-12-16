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

  static let shared = MongleMetalEngine(bundle: .main)

  private let bundle: Bundle
  let device: MTLDevice?
  let commandQueue: MTLCommandQueue?
  let clockOrigin: CFTimeInterval = CACurrentMediaTime()

  @Published private(set) var state: State = .idle

  init(bundle: Bundle) {
    self.bundle = bundle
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
    state = .compiling
    Task.detached(priority: .userInitiated) { [bundle] in
      let result = await Self.compilePipelines(device: device, bundle: bundle)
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

  private nonisolated static func compilePipelines(device: MTLDevice, bundle: Bundle) async -> MonglePipelines? {
    let url =
      bundle.url(forResource: "mongle", withExtension: "msl", subdirectory: "Mongle")
      ?? bundle.url(forResource: "mongle", withExtension: "msl")
    guard let url, let source = try? String(contentsOf: url, encoding: .utf8) else { return nil }

    async let normal = buildPipeline(device: device, bundle: bundle, source: source, isQuaker: 0)
    async let alternate = buildPipeline(device: device, bundle: bundle, source: source, isQuaker: 1)
    guard let mongle = await normal, let quaker = await alternate else { return nil }
    return MonglePipelines(mongle: mongle, quaker: quaker)
  }

  private nonisolated static func buildPipeline(
    device: MTLDevice,
    bundle: Bundle,
    source: String,
    isQuaker: Int
  ) -> MTLRenderPipelineState? {
    if let url = bundle.url(forResource: "variant\(isQuaker)", withExtension: "metallib", subdirectory: "MongleShaders"),
       let library = try? device.makeLibrary(URL: url),
       let pipeline = makePipeline(device: device, library: library) {
      return pipeline
    }

    let options = MTLCompileOptions()
    options.preprocessorMacros = ["IS_QUAKER": isQuaker as NSNumber]
    options.fastMathEnabled = false
    guard let library = try? device.makeLibrary(source: source, options: options) else { return nil }
    return makePipeline(device: device, library: library)
  }

  private nonisolated static func makePipeline(device: MTLDevice, library: MTLLibrary) -> MTLRenderPipelineState? {
    guard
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
