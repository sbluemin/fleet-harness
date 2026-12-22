import CoreGraphics
import Foundation
import Metal
import QuartzCore
import SwiftUI
import UIKit

// MARK: - Uniforms & CPU Animation Rig (matches admiral-3d-glsl.ts)

struct AdmiralMetalUniforms {
  var params0: SIMD4<Float>   // x=uTime, y=uFuzz, z=uYaw, w=uPitch
  var baseCol: SIMD4<Float>   // xyz=uBaseCol, w=0
  var fragOff: SIMD4<Float>   // xy=uFragOffset, zw=0
  var ints0: SIMD4<Int32>     // x=uState, y=uAttentionTone, z=uHat, w=uCape
  var ints1: SIMD4<Int32>     // x=uMini, y=uLightBg, z=uLoopZero, w=uRigExprMode
  var uRig0: SIMD4<Float>     // offset.xyz, roll
  var uRig1: SIMD4<Float>     // scale.xyz, yawAdd
  var uRig2: SIMD4<Float>     // pitchAdd, eyeShift.xy, eyeBlink
  var uRig3: SIMD4<Float>     // wingFlapL, wingFlapR, hatBounce, supermanPose
  var uRig4: SIMD4<Float>     // fightPose, legStride, auraBoost, blushAdd
}

enum AdmiralStarTrick: String, CaseIterable, Equatable, Sendable {
  case none
  case spin
  case tumble
  case barrelRoll = "barrel_roll"
  case starHop = "star_hop"
  case wave

  static let idleTricks: [AdmiralStarTrick] = [.spin, .tumble, .barrelRoll, .starHop, .wave]

  var durationSec: Double {
    switch self {
    case .none: return 0
    case .spin: return 1.05
    case .tumble: return 1.20
    case .barrelRoll: return 1.25
    case .starHop: return 1.15
    case .wave: return 1.45
    }
  }
}

struct AdmiralAnimRig: Equatable, Sendable {
  var offX: Float = 0
  var offY: Float = 0
  var offZ: Float = 0
  var roll: Float = 0
  var scaleX: Float = 1
  var scaleY: Float = 1
  var scaleZ: Float = 1
  var yawAdd: Float = 0
  var pitchAdd: Float = 0
  var eyeX: Float = 0
  var eyeY: Float = 0
  var eyeBlink: Float = 1
  var wingFlapL: Float = 0
  var wingFlapR: Float = 0
  var hatBounce: Float = 0
  var supermanPose: Float = 0
  var fightPose: Float = 0
  var legStride: Float = 0
  var auraBoost: Float = 0.14
  var blushAdd: Float = 0
  var exprMode: Int32 = 0
}

enum Admiral3DSpecMath {
  static let yaw: Float = -0.18
  static let pitch: Float = 0.08
  static let fuzz: Float = 0.92
  static let poseTransitionSec: Double = 0.36
  static let trickMinIntervalSec: Double = 3.5
  static let trickMaxIntervalSec: Double = 8.0

  static func stateCode(_ state: AdmiralStarState) -> Int32 {
    switch state {
    case .idle: return 0
    case .working: return 1
    case .complete: return 2
    case .attention: return 3
    }
  }

  static func hatCode(_ hat: String) -> Int32 {
    switch hat {
    case "admiral": return 0
    case "crown": return 1
    case "explorer": return 2
    case "none": return 3
    case "flower_crown": return 4
    default: return 0
    }
  }

  static func capeCode(_ cape: String) -> Int32 {
    switch cape {
    case "starlight": return 0
    case "hero": return 1
    case "forest": return 2
    case "none": return 3
    case "aurora": return 4
    default: return 0
    }
  }

  static func resolveStarRgb(tone: AdmiralIdentityTone) -> SIMD3<Float> {
    if tone == .amber {
      return SIMD3<Float>(1.0, 0.86, 0.22)
    }
    let vivid: SIMD3<Float>
    switch tone {
    case .crimson: vivid = SIMD3<Float>(0.96, 0.24, 0.30)
    case .amber: vivid = SIMD3<Float>(0.99, 0.67, 0.14)
    case .moss: vivid = SIMD3<Float>(0.10, 0.84, 0.36)
    case .teal: vivid = SIMD3<Float>(0.10, 0.80, 0.76)
    case .cerulean: vivid = SIMD3<Float>(0.14, 0.68, 0.99)
    case .indigo: vivid = SIMD3<Float>(0.40, 0.42, 0.99)
    case .plum: vivid = SIMD3<Float>(0.94, 0.30, 0.82)
    case .rose: vivid = SIMD3<Float>(0.99, 0.36, 0.64)
    }
    return vivid * 0.82 + SIMD3<Float>(repeating: 0.18)
  }

  private static func clamp(_ x: Float, _ lo: Float, _ hi: Float) -> Float {
    x < lo ? lo : (x > hi ? hi : x)
  }

  private static func mix(_ a: Float, _ b: Float, _ k: Float) -> Float {
    a + (b - a) * k
  }

  private static func fract(_ x: Float) -> Float {
    x - floor(x)
  }

  private static func smoothstep(_ edge0: Float, _ edge1: Float, _ x: Float) -> Float {
    let t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
    return t * t * (3 - 2 * t)
  }

  private enum ActivityKind { case think, read, edit, delegate, fallback }

  private static func normalizeActivity(_ activity: String?) -> ActivityKind {
    guard let raw = activity?.lowercased(), !raw.isEmpty else { return .fallback }
    if raw.contains("think") || raw.contains("plan") || raw.contains("reason") { return .think }
    if raw.contains("read") || raw.contains("search") || raw.contains("fetch") || raw.contains("inspect") { return .read }
    if raw.contains("edit") || raw.contains("write") || raw.contains("code") || raw.contains("tool") { return .edit }
    if raw.contains("delegate") || raw.contains("dispatch") || raw.contains("commodore") || raw.contains("steer") { return .delegate }
    return .fallback
  }

  private static func computeBaseRig(
    state: AdmiralStarState,
    activity: String?,
    attentionIsError: Bool,
    t: Float,
    frozen: Bool
  ) -> AdmiralAnimRig {
    var out = AdmiralAnimRig()
    let pi = Float.pi
    let tau = Float.pi * 2

    if frozen {
      switch state {
      case .working:
        out.pitchAdd = 0.06
        out.roll = -0.09
        out.wingFlapL = 0.24
        out.wingFlapR = -0.14
        out.hatBounce = 0.02
        out.auraBoost = 0.56
        out.exprMode = 4
      case .complete:
        out.offY = 0.04
        out.scaleX = 0.96
        out.scaleY = 1.06
        out.scaleZ = 0.96
        out.fightPose = 0.82
        out.hatBounce = 0.035
        out.auraBoost = 0.68
        out.blushAdd = 0.72
        out.exprMode = 1
      case .attention:
        out.roll = attentionIsError ? 0.15 : -0.15
        out.eyeY = 0.03
        out.wingFlapL = 0.36
        out.wingFlapR = 0.36
        out.hatBounce = 0.03
        out.auraBoost = 0.86
        out.exprMode = 3
      case .idle:
        out.auraBoost = 0.14
        out.exprMode = 0
      }
      return out
    }

    let bt = fract(t / 4.2)
    if bt > 0.92 && bt < 0.98 {
      out.eyeBlink = mix(1.0, 0.10, sin(((bt - 0.92) / 0.06) * pi))
    }

    switch state {
    case .idle:
      let breath = sin(t * 2.15)
      let hover = sin(t * 1.65)
      out.offY = hover * 0.045
      out.scaleX = 1.0 + breath * 0.024
      out.scaleY = 1.0 - breath * 0.026
      out.scaleZ = 1.0 + breath * 0.016
      out.roll = sin(t * 1.1) * 0.045
      out.yawAdd = sin(t * 0.85) * 0.065
      let armFloat = sin(t * 2.4) * 0.14
      out.wingFlapL = armFloat
      out.wingFlapR = armFloat
      out.hatBounce = -cos(t * 1.65) * 0.012
      out.auraBoost = 0.13 + 0.05 * sin(t * 2.2)
      out.exprMode = 0

    case .working:
      let kind = normalizeActivity(activity)
      let beat = sin(t * 5.2)
      let bounce = abs(beat)
      let armSwing = sin(t * 6.8)
      out.offY = bounce * 0.058
      out.scaleX = 1.0 - (bounce - 0.45) * 0.06
      out.scaleY = 1.0 + (bounce - 0.45) * 0.075
      out.scaleZ = 1.0 - (bounce - 0.45) * 0.04
      out.roll = sin(t * 3.2) * 0.11
      out.pitchAdd = 0.05 + sin(t * 5.2) * 0.055
      out.yawAdd = sin(t * 2.5) * 0.12
      out.wingFlapL = 0.18 + armSwing * 0.34
      out.wingFlapR = 0.18 - armSwing * 0.34
      out.hatBounce = max(0, sin(t * 5.2 - 0.55)) * 0.058
      out.auraBoost = 0.52 + 0.28 * (0.5 + 0.5 * sin(t * 5.6))
      out.eyeX = sin(t * 2.6) * 0.045
      out.eyeY = -0.015 + cos(t * 2.0) * 0.015
      out.exprMode = 4

      switch kind {
      case .think:
        out.roll = -0.14 + sin(t * 2.1) * 0.06
        out.pitchAdd = -0.05
        out.eyeX = sin(t * 1.5) * 0.05
        out.eyeY = 0.045
      case .read:
        let scan = sin(t * 3.0)
        out.pitchAdd = 0.09 + sin(t * 6.0) * 0.025
        out.yawAdd = scan * 0.14
        out.eyeX = scan * 0.058
        out.eyeY = -0.038
      case .edit:
        let tap = sin(t * 9.2)
        out.scaleX = 1.0 + tap * 0.055
        out.scaleY = 1.0 - tap * 0.065
        out.wingFlapR = 0.24 + sin(t * 11.0) * 0.36
        out.hatBounce = abs(sin(t * 9.2 - 0.4)) * 0.052
      case .delegate:
        out.yawAdd = 0.14 + sin(t * 3.4) * 0.08
        out.wingFlapR = 0.52 + sin(t * 8.4) * 0.30
        out.fightPose = 0.25 + max(0, sin(t * 4.2)) * 0.22
      case .fallback:
        break
      }

    case .complete:
      let cyc = fract(t / 1.85)
      let hop = cyc < 0.58 ? sin((cyc / 0.58) * pi) : sin(((cyc - 0.58) / 0.42) * pi) * 0.48
      let st = (hop - 0.30) * 0.14
      out.offY = hop * 0.155
      out.scaleX = 1.0 - st * 0.58
      out.scaleY = 1.0 + st * 0.88
      out.scaleZ = 1.0 - st * 0.52
      out.roll = sin(t * 4.2) * 0.12
      out.yawAdd = sin(t * 2.4) * 0.09
      out.wingFlapL = 0.46 + sin(t * 10.0) * 0.26
      out.wingFlapR = 0.46 + sin(t * 10.0) * 0.26
      out.fightPose = 0.72 + hop * 0.28
      out.hatBounce = max(0, sin(cyc * tau - 0.48)) * 0.078
      out.auraBoost = 0.66 + 0.26 * hop
      out.blushAdd = 0.76
      out.exprMode = 1

    case .attention:
      let cyc = fract(t / 1.9)
      var hop: Float = 0
      if cyc < 0.24 {
        hop = sin((cyc / 0.24) * pi)
      } else if cyc > 0.28 && cyc < 0.48 {
        hop = sin(((cyc - 0.28) / 0.20) * pi) * 0.64
      }
      out.offY = hop * 0.145
      out.scaleX = 1.0 - hop * 0.07
      out.scaleY = 1.0 + hop * 0.09
      out.scaleZ = 1.0 - hop * 0.05
      out.roll = sin(t * 5.0) * 0.19
      out.yawAdd = sin(t * 3.4) * 0.14
      out.eyeX = sin(t * 3.4) * 0.032
      out.eyeY = 0.035
      out.wingFlapL = 0.30 + sin(t * 9.6) * 0.30
      out.wingFlapR = 0.30 + sin(t * 9.6) * 0.30
      out.hatBounce = hop * 0.072
      out.auraBoost = 0.78 + 0.22 * (0.5 + 0.5 * sin(t * 6.4))
      out.exprMode = 3

      if attentionIsError && cyc > 0.56 && cyc < 0.78 {
        let shU = (cyc - 0.56) / 0.22
        let env = sin(shU * pi)
        out.offX = sin(shU * 26.0) * 0.055 * env
        out.roll += sin(shU * 22.0) * 0.12 * env
      }
    }

    return out
  }

  private static func applyIdleTrick(_ out: inout AdmiralAnimRig, trick: AdmiralStarTrick, progress: Float) {
    let pi = Float.pi
    let tau = Float.pi * 2
    let u = clamp(progress, 0, 1)
    let env = smoothstep(0, 0.12, u) * (1.0 - smoothstep(0.86, 1.0, u))
    let easeU = u * u * (3.0 - 2.0 * u)

    switch trick {
    case .none:
      return

    case .spin:
      let arc = sin(u * pi)
      out.yawAdd += easeU * tau
      out.offY += arc * 0.16
      out.scaleX = mix(out.scaleX, 1.0 - arc * 0.10, env)
      out.scaleY = mix(out.scaleY, 1.0 + arc * 0.15, env)
      out.scaleZ = mix(out.scaleZ, 1.0 - arc * 0.10, env)
      out.roll = mix(out.roll, sin(u * tau) * 0.10, env)
      out.wingFlapL = mix(out.wingFlapL, 0.52 * arc + 0.18, env)
      out.wingFlapR = mix(out.wingFlapR, 0.52 * arc + 0.18, env)
      out.hatBounce += sin(clamp(u - 0.08, 0, 1) * pi) * 0.082
      out.auraBoost += arc * 0.45
      out.blushAdd = max(out.blushAdd, 0.60 * env)
      if u > 0.12 && u < 0.88 { out.exprMode = 1 }

    case .tumble:
      if u < 0.18 {
        let p = sin((u / 0.18) * pi)
        out.offY -= p * 0.085
        out.scaleX = mix(out.scaleX, 1.15, p)
        out.scaleY = mix(out.scaleY, 0.83, p)
        out.scaleZ = mix(out.scaleZ, 1.14, p)
        out.fightPose = -0.25 * p
        out.hatBounce -= p * 0.025
        out.exprMode = 4
      } else if u < 0.82 {
        let air = (u - 0.18) / 0.64
        let easeAir = air * air * (3.0 - 2.0 * air)
        let arc = sin(air * pi)
        out.offY += arc * 0.21
        out.pitchAdd += easeAir * tau
        out.scaleX = mix(1.0, 0.90, arc)
        out.scaleY = mix(1.0, 1.14, arc)
        out.scaleZ = mix(1.0, 0.92, arc)
        out.wingFlapL = 0.42 * arc
        out.wingFlapR = 0.42 * arc
        out.legStride = sin(air * tau) * 0.45
        out.hatBounce += sin(air * pi) * 0.088
        out.auraBoost += arc * 0.56
        out.blushAdd = max(out.blushAdd, 0.55 * arc)
        out.exprMode = air < 0.55 ? 3 : 1
      } else {
        let land = (u - 0.82) / 0.18
        let bounce = sin(land * pi)
        out.offY -= bounce * 0.065
        out.scaleX = mix(1.0, 1.12, bounce)
        out.scaleY = mix(1.0, 0.88, bounce)
        out.scaleZ = mix(1.0, 1.10, bounce)
        out.hatBounce += bounce * 0.062
        out.auraBoost += (1.0 - land) * 0.25
        out.blushAdd = max(out.blushAdd, 0.68 * (1.0 - land))
        out.exprMode = 1
      }

    case .barrelRoll:
      let arc = sin(u * pi)
      out.offX += sin(u * tau) * 0.085
      out.offY += arc * 0.145
      out.roll += easeU * tau
      out.pitchAdd = mix(out.pitchAdd, 0.34 * arc, env)
      out.supermanPose = 0.72 * arc
      out.scaleX = mix(out.scaleX, 0.94, arc)
      out.scaleY = mix(out.scaleY, 1.09, arc)
      out.scaleZ = mix(out.scaleZ, 0.95, arc)
      out.wingFlapL = 0.28 * arc
      out.wingFlapR = 0.28 * arc
      out.hatBounce += sin(clamp(u - 0.06, 0, 1) * pi) * 0.085
      out.auraBoost += arc * 0.58
      out.blushAdd = max(out.blushAdd, 0.64 * env)
      if u > 0.14 && u < 0.92 { out.exprMode = u < 0.52 ? 1 : 5 }

    case .starHop:
      if u < 0.18 {
        let p = sin((u / 0.18) * pi)
        out.offY -= p * 0.09
        out.scaleX = mix(out.scaleX, 1.16, p)
        out.scaleY = mix(out.scaleY, 0.83, p)
        out.scaleZ = mix(out.scaleZ, 1.14, p)
        out.fightPose = -0.26 * p
        out.hatBounce -= p * 0.025
        out.exprMode = 4
      } else if u < 0.86 {
        let air = (u - 0.18) / 0.68
        let hop = air < 0.55 ? sin((air / 0.55) * pi) : sin(((air - 0.55) / 0.45) * pi) * 0.72
        let st = (hop - 0.28) * 0.16
        out.offY += hop * 0.205
        out.scaleX = 1.0 - st * 0.62
        out.scaleY = 1.0 + st * 0.96
        out.scaleZ = 1.0 - st * 0.56
        out.roll = sin(air * tau) * 0.14
        out.wingFlapL = 0.48 + hop * 0.34
        out.wingFlapR = 0.48 + hop * 0.34
        out.fightPose = 0.78 + hop * 0.22
        out.hatBounce += max(0, sin(air * tau - 0.45)) * 0.095
        out.auraBoost += 0.34 + hop * 0.36
        out.blushAdd = max(out.blushAdd, 0.78)
        out.exprMode = 1
      } else {
        let settle = (u - 0.86) / 0.14
        let tail = 1.0 - settle
        out.fightPose = 0.55 * tail
        out.hatBounce += sin(settle * pi) * 0.045
        out.blushAdd = max(out.blushAdd, 0.55 * tail)
        out.exprMode = 1
      }

    case .wave:
      if u < 0.38 {
        let look = u / 0.38
        let sweep = sin(look * tau)
        out.yawAdd += sweep * 0.28
        out.roll += sweep * 0.09
        out.eyeX = sweep * 0.058
        out.eyeY = 0.015
        out.hatBounce += abs(sweep) * 0.024
        out.auraBoost += 0.14 * sin(look * pi)
        out.exprMode = 0
      } else {
        let w = (u - 0.38) / 0.62
        let wEnv = smoothstep(0, 0.16, w) * (1.0 - smoothstep(0.82, 1.0, w))
        let waveOsc = sin(w * 18.0)
        let hop = abs(sin(w * 9.0))
        out.offY += hop * 0.062 * wEnv
        out.roll = mix(out.roll, -0.14 + waveOsc * 0.08, wEnv)
        out.yawAdd = mix(out.yawAdd, 0.09 + sin(w * 6.0) * 0.06, wEnv)
        out.wingFlapR = mix(out.wingFlapR, 0.66 + waveOsc * 0.36, wEnv)
        out.wingFlapL = mix(out.wingFlapL, -0.06, wEnv)
        out.hatBounce += hop * 0.054 * wEnv
        out.auraBoost += 0.34 * wEnv
        out.blushAdd = max(out.blushAdd, 0.70 * wEnv)
        if w > 0.08 && w < 0.90 { out.exprMode = 5 }
      }
    }
  }

  static func computeRig(
    state: AdmiralStarState,
    prevState: AdmiralStarState,
    transBlend: Float,
    activity: String?,
    attentionIsError: Bool,
    timeSec: Float,
    frozen: Bool,
    trick: AdmiralStarTrick,
    trickProgress: Float
  ) -> AdmiralAnimRig {
    let curr = computeBaseRig(
      state: state,
      activity: activity,
      attentionIsError: attentionIsError,
      t: timeSec,
      frozen: frozen
    )

    var out: AdmiralAnimRig
    let blend: Float = (frozen || prevState == state) ? 1.0 : smoothstep(0, 1, clamp(transBlend, 0, 1))
    if blend >= 0.999 {
      out = curr
    } else {
      let prev = computeBaseRig(
        state: prevState,
        activity: activity,
        attentionIsError: attentionIsError,
        t: timeSec,
        frozen: false
      )
      out = AdmiralAnimRig(
        offX: mix(prev.offX, curr.offX, blend),
        offY: mix(prev.offY, curr.offY, blend),
        offZ: mix(prev.offZ, curr.offZ, blend),
        roll: mix(prev.roll, curr.roll, blend),
        scaleX: mix(prev.scaleX, curr.scaleX, blend),
        scaleY: mix(prev.scaleY, curr.scaleY, blend),
        scaleZ: mix(prev.scaleZ, curr.scaleZ, blend),
        yawAdd: mix(prev.yawAdd, curr.yawAdd, blend),
        pitchAdd: mix(prev.pitchAdd, curr.pitchAdd, blend),
        eyeX: mix(prev.eyeX, curr.eyeX, blend),
        eyeY: mix(prev.eyeY, curr.eyeY, blend),
        eyeBlink: mix(prev.eyeBlink, curr.eyeBlink, blend),
        wingFlapL: mix(prev.wingFlapL, curr.wingFlapL, blend),
        wingFlapR: mix(prev.wingFlapR, curr.wingFlapR, blend),
        hatBounce: mix(prev.hatBounce, curr.hatBounce, blend),
        supermanPose: mix(prev.supermanPose, curr.supermanPose, blend),
        fightPose: mix(prev.fightPose, curr.fightPose, blend),
        legStride: mix(prev.legStride, curr.legStride, blend),
        auraBoost: mix(prev.auraBoost, curr.auraBoost, blend),
        blushAdd: mix(prev.blushAdd, curr.blushAdd, blend),
        exprMode: blend >= 0.5 ? curr.exprMode : prev.exprMode
      )
    }

    if !frozen && state == .idle && trick != .none {
      applyIdleTrick(&out, trick: trick, progress: trickProgress)
    }

    out.hatBounce = clamp(out.hatBounce, -0.14, 0.16)
    return out
  }
}

// MARK: - Shared Offscreen Metal Engine

struct Admiral3DRenderSpec: Equatable, Sendable {
  let style: AdmiralStyle
  let state: AdmiralStarState
  let activity: String?
  let attentionIsError: Bool
  let size: CGFloat
  let isLightBg: Bool
  let frozen: Bool
}

@MainActor
final class AdmiralMetalEngine: ObservableObject {
  enum State: Equatable {
    case idle
    case compiling
    case ready
    case failed
  }

  static let shared = AdmiralMetalEngine(bundle: .main)

  private let bundle: Bundle
  let device: MTLDevice?
  let commandQueue: MTLCommandQueue?
  private var pipeline: MTLRenderPipelineState?
  private let clockOrigin: CFTimeInterval = CACurrentMediaTime()
  private let colorSpace = CGColorSpaceCreateDeviceRGB()
  private let bitmapInfo = CGBitmapInfo(
    rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
  )

  private var targets: [Int: MTLTexture] = [:]

  private final class Slot {
    let id = UUID()
    var spec: Admiral3DRenderSpec
    var isActive: Bool
    var isWindowAttached: Bool
    var pixelSize: Int
    var onImage: (CGImage) -> Void

    var prevState: AdmiralStarState
    var transStartedAt: CFTimeInterval = 0
    var transProgress: Double = 1.0

    var activeTrick: AdmiralStarTrick = .none
    var lastTrick: AdmiralStarTrick?
    var trickStartedAt: CFTimeInterval = 0
    var nextTrickAt: CFTimeInterval?

    var lastRenderedAt: CFTimeInterval = 0
    var lastStaticKey: String?
    var hasRendered = false

    init(
      spec: Admiral3DRenderSpec,
      isActive: Bool,
      isWindowAttached: Bool,
      pixelSize: Int,
      onImage: @escaping (CGImage) -> Void
    ) {
      self.spec = spec
      self.isActive = isActive
      self.isWindowAttached = isWindowAttached
      self.pixelSize = pixelSize
      self.onImage = onImage
      self.prevState = spec.state
    }
  }

  private var slots: [UUID: Slot] = [:]
  private var displayLink: CADisplayLink?
  private var memoryObserver: NSObjectProtocol?

  @Published private(set) var state: State = .idle

  init(bundle: Bundle) {
    self.bundle = bundle
    let dev = MTLCreateSystemDefaultDevice()
    self.device = dev
    self.commandQueue = dev?.makeCommandQueue()
    self.memoryObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.targets.removeAll()
      }
    }
  }

  func ensureCompiled() {
    guard state == .idle else { return }
    guard let device, commandQueue != nil else {
      state = .failed
      return
    }
    state = .compiling
    Task.detached(priority: .userInitiated) { [bundle] in
      let compiled = Self.compilePipeline(device: device, bundle: bundle)
      await MainActor.run {
        if let compiled {
          self.pipeline = compiled
          self.state = .ready
          self.renderVisibleSlotsNow()
          self.syncDisplayLink()
        } else {
          self.state = .failed
        }
      }
    }
  }

  nonisolated static func compilePipeline(device: MTLDevice, bundle: Bundle) -> MTLRenderPipelineState? {
    let url =
      bundle.url(forResource: "admiral", withExtension: "msl", subdirectory: "Admiral")
      ?? bundle.url(forResource: "admiral", withExtension: "msl")
    guard let url, let source = try? String(contentsOf: url, encoding: .utf8) else {
      return nil
    }
    let options = MTLCompileOptions()
    options.fastMathEnabled = false
    guard let library = try? device.makeLibrary(source: source, options: options),
          let vertexFn = library.makeFunction(name: "admiralVertexMain"),
          let fragmentFn = library.makeFunction(name: "admiralFragmentMain")
    else {
      return nil
    }

    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = vertexFn
    desc.fragmentFunction = fragmentFn
    guard let colorAttachment = desc.colorAttachments[0] else { return nil }
    colorAttachment.pixelFormat = .bgra8Unorm
    // Fragment shader outputs premultiplied sRGB directly onto cleared transparent offscreen texture.
    colorAttachment.isBlendingEnabled = false

    return try? device.makeRenderPipelineState(descriptor: desc)
  }

  static func quantizedPixelSize(pointSize: CGFloat, screenScale: CGFloat) -> Int {
    let clampedScale = min(max(screenScale, 1.0), 2.5)
    let raw = Int(ceil(max(16.0, pointSize) * clampedScale))
    let buckets = [64, 96, 128, 192, 256, 320]
    for b in buckets where raw <= b {
      return b
    }
    return 320
  }

  func register(
    spec: Admiral3DRenderSpec,
    isActive: Bool,
    isWindowAttached: Bool,
    screenScale: CGFloat,
    onImage: @escaping (CGImage) -> Void
  ) -> UUID {
    ensureCompiled()
    let now = CACurrentMediaTime()
    let slot = Slot(
      spec: spec,
      isActive: isActive,
      isWindowAttached: isWindowAttached,
      pixelSize: Self.quantizedPixelSize(pointSize: spec.size, screenScale: screenScale),
      onImage: onImage
    )
    if !spec.frozen && spec.state == .idle {
      slot.nextTrickAt = now + Self.randomTrickDelay()
    }
    slots[slot.id] = slot
    if state == .ready && slot.isActive && slot.isWindowAttached {
      render(slot: slot, now: now, frameCache: nil)
    }
    syncDisplayLink()
    return slot.id
  }

  func update(
    slotId: UUID,
    spec: Admiral3DRenderSpec,
    isActive: Bool,
    isWindowAttached: Bool,
    screenScale: CGFloat
  ) {
    guard let slot = slots[slotId] else { return }
    let now = CACurrentMediaTime()
    let prevSpec = slot.spec
    let nextPx = Self.quantizedPixelSize(pointSize: spec.size, screenScale: screenScale)
    let visualChanged = prevSpec != spec || slot.pixelSize != nextPx
    let becameVisible = (!slot.isActive || !slot.isWindowAttached) && (isActive && isWindowAttached)

    if prevSpec.state != spec.state {
      if spec.frozen {
        slot.prevState = spec.state
        slot.transProgress = 1.0
      } else {
        slot.prevState = prevSpec.state
        slot.transStartedAt = now
        slot.transProgress = 0.0
      }
      if spec.state != .idle {
        slot.activeTrick = .none
        slot.nextTrickAt = nil
      } else if !spec.frozen {
        slot.nextTrickAt = now + Self.randomTrickDelay()
      }
    } else if prevSpec.frozen != spec.frozen {
      if spec.frozen {
        slot.activeTrick = .none
        slot.nextTrickAt = nil
        slot.prevState = spec.state
        slot.transProgress = 1.0
      } else if spec.state == .idle && slot.nextTrickAt == nil {
        slot.nextTrickAt = now + Self.randomTrickDelay()
      }
    }

    slot.spec = spec
    slot.isActive = isActive
    slot.isWindowAttached = isWindowAttached
    slot.pixelSize = nextPx

    if visualChanged {
      slot.lastStaticKey = nil
    }

    if state == .ready && slot.isActive && slot.isWindowAttached && (visualChanged || becameVisible || !slot.hasRendered) {
      render(slot: slot, now: now, frameCache: nil)
    }
    syncDisplayLink()
  }

  func unregister(slotId: UUID) {
    slots.removeValue(forKey: slotId)
    syncDisplayLink()
    if slots.isEmpty {
      targets.removeAll()
    }
  }

  private static func randomTrickDelay() -> Double {
    Double.random(in: Admiral3DSpecMath.trickMinIntervalSec...Admiral3DSpecMath.trickMaxIntervalSec)
  }

  private static func pickNextTrick(excluding last: AdmiralStarTrick?) -> AdmiralStarTrick {
    let candidates = AdmiralStarTrick.idleTricks.filter { $0 != last }
    return candidates.randomElement() ?? .spin
  }

  private func syncDisplayLink() {
    guard state == .ready else {
      stopDisplayLink()
      return
    }
    var hasAnimated = false
    var needsFastFps = false
    for slot in slots.values where slot.isActive && slot.isWindowAttached && !slot.spec.frozen {
      hasAnimated = true
      if slot.spec.state != .idle || slot.activeTrick != .none || slot.transProgress < 1.0 {
        needsFastFps = true
      }
    }

    guard hasAnimated else {
      stopDisplayLink()
      return
    }

    if displayLink == nil {
      let proxy = DisplayLinkProxy { [weak self] in
        self?.handleDisplayTick()
      }
      let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.tick))
      link.add(to: .main, forMode: .common)
      displayLink = link
    }
    let desiredFps: Float = needsFastFps ? 30 : 15
    displayLink?.preferredFrameRateRange = CAFrameRateRange(
      minimum: min(desiredFps, 15),
      maximum: desiredFps,
      preferred: desiredFps
    )
    displayLink?.isPaused = false
  }

  private func stopDisplayLink() {
    displayLink?.invalidate()
    displayLink = nil
  }

  private func renderVisibleSlotsNow() {
    let now = CACurrentMediaTime()
    var cache: [String: CGImage] = [:]
    for slot in slots.values where slot.isActive && slot.isWindowAttached {
      render(slot: slot, now: now, frameCache: &cache)
    }
  }

  private func handleDisplayTick() {
    guard state == .ready else {
      stopDisplayLink()
      return
    }
    let now = CACurrentMediaTime()
    var cache: [String: CGImage] = [:]
    var needsResync = false

    for slot in slots.values where slot.isActive && slot.isWindowAttached {
      if slot.spec.frozen {
        if !slot.hasRendered || slot.lastStaticKey == nil {
          render(slot: slot, now: now, frameCache: &cache)
        }
        continue
      }

      // Update idle trick scheduling.
      if slot.spec.state == .idle {
        if slot.activeTrick != .none {
          let elapsed = now - slot.trickStartedAt
          if elapsed >= slot.activeTrick.durationSec {
            slot.activeTrick = .none
            slot.nextTrickAt = now + Self.randomTrickDelay()
            needsResync = true
          }
        } else if let nextAt = slot.nextTrickAt, now >= nextAt {
          let picked = Self.pickNextTrick(excluding: slot.lastTrick)
          slot.activeTrick = picked
          slot.lastTrick = picked
          slot.trickStartedAt = now
          slot.nextTrickAt = nil
          needsResync = true
        }
      }

      // Per-slot frame pacing: 15 fps for calm idle, 30 fps for active/trick/transition.
      let fast = slot.spec.state != .idle || slot.activeTrick != .none || slot.transProgress < 1.0
      let minInterval = fast ? (1.0 / 32.0) : (1.0 / 16.0)
      if slot.hasRendered && (now - slot.lastRenderedAt) < minInterval {
        continue
      }

      let wasTransitioning = slot.transProgress < 1.0
      render(slot: slot, now: now, frameCache: &cache)
      if wasTransitioning && slot.transProgress >= 1.0 {
        needsResync = true
      }
    }

    if needsResync {
      syncDisplayLink()
    }
  }

  private func render(slot: Slot, now: CFTimeInterval, frameCache: UnsafeMutablePointer<[String: CGImage]>?) {
    let spec = slot.spec
    if !spec.frozen && slot.transProgress < 1.0 {
      let next = min(1.0, (now - slot.transStartedAt) / Admiral3DSpecMath.poseTransitionSec)
      slot.transProgress = next
      if next >= 1.0 {
        slot.prevState = spec.state
      }
    }

    let timeSec: Float = spec.frozen ? 0.0 : Float(now - clockOrigin)
    let trickProgress: Float
    if !spec.frozen && spec.state == .idle && slot.activeTrick != .none {
      trickProgress = Float(min(1.0, max(0.0, (now - slot.trickStartedAt) / max(0.001, slot.activeTrick.durationSec))))
    } else {
      trickProgress = 0
    }

    let mini: Int32 = spec.size <= 24 ? 1 : 0
    let dedupeKey = [
      "\(slot.pixelSize)",
      spec.style.tone.rawValue,
      spec.style.hat,
      spec.style.cape,
      spec.state.rawValue,
      slot.prevState.rawValue,
      spec.activity ?? "",
      spec.attentionIsError ? "1" : "0",
      spec.isLightBg ? "1" : "0",
      "\(mini)",
      spec.frozen ? "F" : "A",
      slot.activeTrick.rawValue,
      spec.frozen ? "0" : "\(Int(trickProgress * 1000))",
      spec.frozen ? "1" : "\(Int(slot.transProgress * 1000))",
    ].joined(separator: "|")

    if spec.frozen && slot.lastStaticKey == dedupeKey && slot.hasRendered {
      return
    }

    if let cached = frameCache?.pointee[dedupeKey] {
      slot.lastRenderedAt = now
      slot.hasRendered = true
      if spec.frozen { slot.lastStaticKey = dedupeKey }
      slot.onImage(cached)
      return
    }

    let rig = Admiral3DSpecMath.computeRig(
      state: spec.state,
      prevState: slot.prevState,
      transBlend: spec.frozen ? 1.0 : Float(slot.transProgress),
      activity: spec.activity,
      attentionIsError: spec.attentionIsError,
      timeSec: timeSec,
      frozen: spec.frozen,
      trick: slot.activeTrick,
      trickProgress: trickProgress
    )

    let rgb = Admiral3DSpecMath.resolveStarRgb(tone: spec.style.tone)
    var uniforms = AdmiralMetalUniforms(
      params0: SIMD4<Float>(timeSec, Admiral3DSpecMath.fuzz, Admiral3DSpecMath.yaw, Admiral3DSpecMath.pitch),
      baseCol: SIMD4<Float>(rgb.x, rgb.y, rgb.z, 0),
      fragOff: SIMD4<Float>(0, Float(slot.pixelSize), 0, 0),
      ints0: SIMD4<Int32>(
        Admiral3DSpecMath.stateCode(spec.state),
        spec.attentionIsError ? 1 : 0,
        Admiral3DSpecMath.hatCode(spec.style.hat),
        Admiral3DSpecMath.capeCode(spec.style.cape)
      ),
      ints1: SIMD4<Int32>(
        mini,
        spec.isLightBg ? 1 : 0,
        0,
        rig.exprMode
      ),
      uRig0: SIMD4<Float>(rig.offX, rig.offY, rig.offZ, rig.roll),
      uRig1: SIMD4<Float>(rig.scaleX, rig.scaleY, rig.scaleZ, rig.yawAdd),
      uRig2: SIMD4<Float>(rig.pitchAdd, rig.eyeX, rig.eyeY, rig.eyeBlink),
      uRig3: SIMD4<Float>(rig.wingFlapL, rig.wingFlapR, rig.hatBounce, rig.supermanPose),
      uRig4: SIMD4<Float>(rig.fightPose, rig.legStride, rig.auraBoost, rig.blushAdd)
    )

    guard let image = renderOffscreen(pixelSize: slot.pixelSize, uniforms: &uniforms) else {
      return
    }
    frameCache?.pointee[dedupeKey] = image
    slot.lastRenderedAt = now
    slot.hasRendered = true
    if spec.frozen { slot.lastStaticKey = dedupeKey }
    slot.onImage(image)
  }

  private func renderOffscreen(pixelSize: Int, uniforms: inout AdmiralMetalUniforms) -> CGImage? {
    guard let device, let commandQueue, let pipeline else { return nil }

    let texture: MTLTexture
    if let existing = targets[pixelSize] {
      texture = existing
    } else {
      let desc = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: .bgra8Unorm,
        width: pixelSize,
        height: pixelSize,
        mipmapped: false
      )
      desc.usage = [.renderTarget]
      desc.storageMode = .shared
      guard let created = device.makeTexture(descriptor: desc) else { return nil }
      targets[pixelSize] = created
      texture = created
    }

    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = texture
    pass.colorAttachments[0].loadAction = .clear
    pass.colorAttachments[0].storeAction = .store
    pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)

    guard let commandBuffer = commandQueue.makeCommandBuffer(),
          let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: pass)
    else {
      return nil
    }

    encoder.setRenderPipelineState(pipeline)
    encoder.setFragmentBytes(&uniforms, length: MemoryLayout<AdmiralMetalUniforms>.stride, index: 0)
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    encoder.endEncoding()

    commandBuffer.commit()
    commandBuffer.waitUntilCompleted()
    guard commandBuffer.status == .completed else { return nil }

    let bytesPerRow = pixelSize * 4
    var data = Data(count: bytesPerRow * pixelSize)
    data.withUnsafeMutableBytes { ptr in
      guard let base = ptr.baseAddress else { return }
      texture.getBytes(
        base,
        bytesPerRow: bytesPerRow,
        from: MTLRegionMake2D(0, 0, pixelSize, pixelSize),
        mipmapLevel: 0
      )
    }

    guard let provider = CGDataProvider(data: data as CFData) else { return nil }
    return CGImage(
      width: pixelSize,
      height: pixelSize,
      bitsPerComponent: 8,
      bitsPerPixel: 32,
      bytesPerRow: bytesPerRow,
      space: colorSpace,
      bitmapInfo: bitmapInfo,
      provider: provider,
      decode: nil,
      shouldInterpolate: true,
      intent: .defaultIntent
    )
  }
}

private final class DisplayLinkProxy: NSObject {
  private let handler: () -> Void

  init(handler: @escaping () -> Void) {
    self.handler = handler
  }

  @objc func tick() {
    handler()
  }
}

// MARK: - Lightweight UIView Host (CALayer.contents, zero per-avatar CAMetalLayer)

private final class Admiral3DLayerHostView: UIView {
  var onWindowChange: ((Bool, CGFloat) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    isUserInteractionEnabled = false
    layer.isOpaque = false
    layer.contentsGravity = .resizeAspect
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    let scale = window?.screen.scale ?? UIScreen.main.scale
    layer.contentsScale = scale
    onWindowChange?(window != nil, scale)
  }
}

struct Admiral3DAvatarCanvasView: UIViewRepresentable {
  let spec: Admiral3DRenderSpec
  let isActive: Bool
  let onFirstFrame: () -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(onFirstFrame: onFirstFrame)
  }

  func makeUIView(context: Context) -> UIView {
    let view = Admiral3DLayerHostView(frame: CGRect(x: 0, y: 0, width: spec.size, height: spec.size))
    context.coordinator.attach(view: view, spec: spec, isActive: isActive)
    return view
  }

  func updateUIView(_ uiView: UIView, context: Context) {
    context.coordinator.update(spec: spec, isActive: isActive)
  }

  static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
    coordinator.teardown()
  }

  @MainActor
  final class Coordinator {
    private weak var hostView: Admiral3DLayerHostView?
    private var slotId: UUID?
    private var lastSpec: Admiral3DRenderSpec?
    private var lastIsActive = false
    private var isWindowAttached = false
    private var screenScale: CGFloat = UIScreen.main.scale
    private var reportedFirstFrame = false
    private let onFirstFrame: () -> Void

    init(onFirstFrame: @escaping () -> Void) {
      self.onFirstFrame = onFirstFrame
    }

    fileprivate func attach(view: Admiral3DLayerHostView, spec: Admiral3DRenderSpec, isActive: Bool) {
      self.hostView = view
      self.lastSpec = spec
      self.lastIsActive = isActive
      self.isWindowAttached = view.window != nil
      self.screenScale = view.window?.screen.scale ?? UIScreen.main.scale

      view.onWindowChange = { [weak self] attached, scale in
        guard let self else { return }
        self.isWindowAttached = attached
        self.screenScale = scale
        if let slotId = self.slotId, let currentSpec = self.lastSpec {
          AdmiralMetalEngine.shared.update(
            slotId: slotId,
            spec: currentSpec,
            isActive: self.lastIsActive,
            isWindowAttached: attached,
            screenScale: scale
          )
        }
      }

      self.slotId = AdmiralMetalEngine.shared.register(
        spec: spec,
        isActive: isActive,
        isWindowAttached: isWindowAttached,
        screenScale: screenScale
      ) { [weak self] image in
        guard let self, let view = self.hostView else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        view.layer.contents = image
        CATransaction.commit()
        if !self.reportedFirstFrame {
          self.reportedFirstFrame = true
          // A warm renderer can draw synchronously during updateUIView.
          // Notify SwiftUI after that update so the fallback is removed on reentry.
          Task { @MainActor [weak self] in self?.onFirstFrame() }
        }
      }
    }

    func update(spec: Admiral3DRenderSpec, isActive: Bool) {
      lastSpec = spec
      lastIsActive = isActive
      guard let slotId else { return }
      AdmiralMetalEngine.shared.update(
        slotId: slotId,
        spec: spec,
        isActive: isActive,
        isWindowAttached: isWindowAttached,
        screenScale: screenScale
      )
    }

    func teardown() {
      if let slotId {
        AdmiralMetalEngine.shared.unregister(slotId: slotId)
        self.slotId = nil
      }
      hostView?.onWindowChange = nil
      hostView?.layer.contents = nil
    }
  }
}
