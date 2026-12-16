import Foundation
import simd

struct MongleLook: Equatable, Sendable {
  let base: Int
  let tone: String?
  /// The first plain base drawn for this key; the editor's "back to first" returns to it.
  var origin: Int? = nil
}

struct MonglePreset: Decodable, Equatable, Sendable {
  let id: Int
  let tone: String
  let tempo: Double
  let phase: Double
  let shape: Int
  let morph: Int
  let color: [Float]

  var colorSIMD: SIMD3<Float> {
    guard color.count >= 3 else { return SIMD3<Float>(0.5, 0.5, 0.5) }
    return SIMD3<Float>(color[0], color[1], color[2])
  }
}

struct MongleSpec: Decodable, Equatable, Sendable {
  let presets: [MonglePreset]
  let plainCount: Int
  let vivid: [String: [Float]]
  let pastel: [String: [Float]]
  let states: [String: Int]
  let activities: [String: Int]
  let roles: [String: Int]
  let cycleMs: [String: Double]
  let holdMs: Double
  let transitionMs: Double
  let yaw: Float
  let pitch: Float
  let fuzz: Float
  let maxSize: Int

  static let shared: MongleSpec? = loadFromBundle()

  static func loadFromBundle(_ bundle: Bundle = .main) -> MongleSpec? {
    let url =
      bundle.url(forResource: "spec", withExtension: "json", subdirectory: "Mongle")
      ?? bundle.url(forResource: "spec", withExtension: "json")
    guard
      let url,
      let data = try? Data(contentsOf: url),
      let spec = try? JSONDecoder().decode(MongleSpec.self, from: data),
      !spec.presets.isEmpty,
      spec.plainCount > 0,
      spec.presets.allSatisfy({ $0.color.count >= 3 })
    else {
      return nil
    }
    return spec
  }

  /// Mirrors `fallbackMongleBase` in `runtime/fleet-protocol/features/workspace/shared/avatars.ts`:
  /// UTF-16 code units hashed with 32-bit FNV-1a modulo `plainCount`, 1-indexed.
  func fallbackBase(forKey key: String) -> Int {
    let count = max(1, plainCount)
    var hash: UInt32 = 0x811c9dc5
    for unit in key.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 0x01000193
    }
    return Int(hash % UInt32(count)) + 1
  }

  static func commodoreAvatarKey(_ commodoreId: String) -> String {
    "theater:commodore:\(commodoreId)"
  }

  func preset(forBase id: Int) -> MonglePreset {
    presets.first(where: { $0.id == id }) ?? presets[0]
  }

  func resolveLook(forCommodoreId commodoreId: String, in book: [String: MongleLook]) -> MongleLook {
    let key = Self.commodoreAvatarKey(commodoreId)
    if let stored = book[key], isValidBase(stored.base) {
      let promoted = stored.base > plainCount
      let validTone: String? = (!promoted && stored.tone.flatMap { vivid[$0] } != nil) ? stored.tone : nil
      return MongleLook(base: stored.base, tone: validTone, origin: stored.origin)
    }
    return MongleLook(base: fallbackBase(forKey: key), tone: nil)
  }

  /// Promoted Commodores (bases past the plain range) keep a locked signature color.
  func isPromotedBase(_ id: Int) -> Bool {
    id > plainCount && isValidBase(id)
  }

  /// Mirrors `mongleVoiceOf`: plain mongles share one voice, each promoted base has its own.
  func voice(ofBase id: Int) -> Int? {
    isPromotedBase(id) ? id : nil
  }

  func isValidBase(_ id: Int) -> Bool {
    presets.contains { $0.id == id }
  }

  func resolveColor(preset: MonglePreset, tone: String?, role: String) -> SIMD3<Float> {
    if preset.morph > 0 {
      return preset.colorSIMD
    }
    let resolvedTone = tone ?? preset.tone
    let palette = (role == "commodore") ? vivid : pastel
    if let rgb = palette[resolvedTone], rgb.count >= 3 {
      return SIMD3<Float>(rgb[0], rgb[1], rgb[2])
    }
    return preset.colorSIMD
  }

  func stateName(for phase: String) -> String {
    switch phase {
    case "turn":
      return "running"
    case "error", "retrying":
      return "error"
    default:
      return "idle"
    }
  }

  func activityName(for run: CommodoreRunStatus, isQuaker: Bool) -> String? {
    guard run.phase == "turn", !isQuaker, let step = run.step else {
      return nil
    }
    return activities[step] != nil ? step : nil
  }

  func stateCode(_ name: String) -> Int32 {
    Int32(states[name] ?? 0)
  }

  func activityCode(_ name: String?) -> Int32 {
    guard let name else { return 0 }
    return Int32(activities[name] ?? 0)
  }

  func roleCode(_ name: String) -> Int32 {
    Int32(roles[name] ?? 0)
  }

  func cycleDurationMs(for activity: String?) -> Double {
    if let activity, let ms = cycleMs[activity] {
      return ms
    }
    return cycleMs["default"] ?? 1400.0
  }
}

/// Exact binary layout matching `struct Uniforms` at the top of `Resources/Mongle/mongle.msl` (buffer 0).
struct MongleUniforms {
  var uTime: Float
  var uTempo: Float
  var uPhase: Float
  var uFuzz: Float
  var uYaw: Float
  var uPitch: Float
  var uShape: Int32
  var uQuaker: Int32
  var uState: Int32
  var uActivity: Int32
  var uPrevState: Int32
  var uPrevActivity: Int32
  var uRole: Int32
  var uMini: Int32
  var uStatic: Int32
  var uLightBg: Int32
  var uBaseCol: SIMD3<Float>
  var uFragOffset: SIMD2<Float>
  var uLoopZero: Int32
  var uTransBlend: Float
}
