import Foundation

/// Model names people read. Ids such as `opus[1m]` never reach the screen.
enum ModelNames {
  private static let claudeFamilies: Set<String> = ["fable", "opus", "sonnet", "haiku"]

  /// `canonicalModelId`: folds the older spellings of a stored id into the one the roster uses.
  static func canonical(_ id: String) -> String {
    var value = id.trimmingCharacters(in: .whitespacesAndNewlines)
    let legacy = "claude-gateway--", claude = "claude--"
    if value.hasPrefix(legacy) {
      let scoped = String(value.dropFirst(legacy.count))
      guard scoped.contains("--"), !scoped.hasPrefix(claude) else { return value }
      value = scoped.hasSuffix("[1m]") ? String(scoped.dropLast(4)) : scoped
    }
    if value.hasPrefix(claude) {
      let alias = String(value.dropFirst(claude.count))
      let family = alias.hasSuffix("-1m") ? String(alias.dropLast(3)) : alias
      return family != alias || claudeFamilies.contains(family) ? "\(family)[1m]" : value
    }
    return claudeFamilies.contains(value) ? "\(value)[1m]" : value
  }

  /// `prettyModelId`, for a model outside the roster. The Claude families only come with the 1M window,
  /// so their name leaves it out like the roster label does.
  static func pretty(_ id: String) -> String {
    var bare = canonical(id)
    if let scope = bare.range(of: "--", options: .backwards) { bare = String(bare[scope.upperBound...]) }
    if bare.hasSuffix("[1m]") {
      let family = String(bare.dropLast(4))
      bare = claudeFamilies.contains(family) ? family : "\(family)-1M"
    }
    return bare.split(whereSeparator: { $0 == "-" || $0 == "_" }).map { token in
      token.range(of: "^(gpt|o[0-9]|glm|qwen)", options: [.regularExpression, .caseInsensitive]) != nil
        ? token.uppercased() : token.prefix(1).uppercased() + token.dropFirst()
    }.joined(separator: " ")
  }

  static func row(_ id: String, in roster: [ProfileModelGroup]) -> ProfileModelRow? {
    let wanted = canonical(id)
    return roster.lazy.flatMap(\.rows).first { canonical($0.modelId) == wanted }
  }

  static func display(_ id: String, in roster: [ProfileModelGroup]) -> String {
    row(id, in: roster)?.label ?? pretty(id)
  }

  static func effort(_ value: String) -> String { value == "medium" ? "MED" : value.uppercased() }
}

/// The recommendation rules of `commodore-intelligence.tsx`: the lowest effort whose score reaches the role's
/// threshold. A missing score is never treated as a low one.
struct ProfileModelGuide: Equatable, Sendable {
  enum Role: String, Sendable { case commodore = "overseer", commander = "lead" }

  struct Pool: Equatable, Sendable {
    struct Ready: Equatable, Sendable { let name: String; let effort: String }
    let total: Int
    let ready: [Ready]
    let resting: Int
  }

  let thresholds: [String: Double]
  let pool: Pool

  func threshold(_ role: Role) -> Double? { thresholds[role.rawValue] }

  static func lowestEffort(_ ladder: [String], scores: [String: Double], threshold: Double) -> String? {
    ladder.first { (scores[$0] ?? -.infinity) >= threshold }
  }

  init(settings: SettingsAgentSettings, quota: SettingsQuotaSummary?, roster: [ProfileModelGroup]) {
    thresholds = settings.roleThresholds
    let lead = settings.roleThresholds[Role.commander.rawValue]
    let catalog = settings.catalogModelMap
    let providers = Dictionary(
      settings.catalogProviders.flatMap { provider in provider.models.map { ($0.id, provider.id) } },
      uniquingKeysWith: { first, _ in first }
    )
    var ready: [Pool.Ready] = []
    var resting = 0
    var total = 0
    for entry in settings.modelPool.models {
      guard let provider = SettingsRoutingPoolRules.providerId(forModelId: entry.id, catalog: providers) else { continue }
      total += 1
      let model = catalog[entry.id]
      let row = ModelNames.row(entry.id, in: roster)
      let ladder = model?.effortLevels ?? row?.chips.map(\.effort) ?? []
      let exposed = ladder.filter { entry.efforts?.contains($0) ?? true }
      guard let lead, let effort = Self.lowestEffort(exposed, scores: model?.intelligence ?? [:], threshold: lead) else { continue }
      let signedIn = SettingsRoutingPoolRules.isProviderVisible(status: settings.modelLogin[provider] ?? nil, provider: provider)
      let limits = quota?.providers.first { $0.id == provider }
      let readable = limits?.status == "ok" || limits?.status == "stale"
      let exhausted = readable && limits?.windows.contains { window in
        // A scoped window only binds the models it names; an aggregate restates the others.
        !window.isAggregate && window.usedPercent != nil && (window.scope.map { row?.quotaScopes.contains($0) == true } ?? true)
          && (window.pressure == "critical" || (window.pressure == nil && (window.usedPercent ?? 0) >= 95))
      } == true
      if signedIn && !exhausted {
        ready.append(.init(name: model?.name ?? row?.label ?? ModelNames.pretty(entry.id), effort: effort))
      } else {
        resting += 1
      }
    }
    pool = Pool(total: total, ready: ready, resting: resting)
  }
}

/// `measureOf`: the breakdown's total and the last call's input measure one window differently, so prefer the total.
struct ProfileContextUsage: Equatable, Sendable {
  struct Slice: Equatable, Sendable { let name: String; let tokens: Double }
  let window: Double
  let occupied: Double
  let compactAt: Double?
  let estimated: Bool
  let slices: [Slice]

  var ratio: Double { occupied / window }
  var percent: Int { Int((ratio * 100).rounded()) }
  var compactPercent: Int? { compactAt.map { Int(($0 / window * 100).rounded()) } }

  enum Tone { case normal, warning, critical }
  var tone: Tone {
    let limit = (compactAt ?? window) / window
    return ratio >= limit * 0.97 ? .critical : ratio >= limit * 0.75 ? .warning : .normal
  }

  init?(json: [String: Any]?) {
    guard let json, let window = Self.number(json["window"]), window > 0 else { return nil }
    let detail = json["detail"] as? [String: Any]
    let occupied = Self.number(detail?["total"]) ?? Self.number(json["inputTokens"]) ?? 0
    guard occupied > 0 || detail?["totalSource"] is String else { return nil }
    self.window = window
    self.occupied = occupied
    compactAt = Self.number(json["compactAt"])
    estimated = detail?["totalSource"] as? String == "estimated"
    slices = ((detail?["slices"] as? [[String: Any]]) ?? []).compactMap { row in
      guard let name = row["name"] as? String, let tokens = Self.number(row["tokens"]), tokens > 0 else { return nil }
      return Slice(name: name, tokens: tokens)
    }
  }

  private static func number(_ raw: Any?) -> Double? {
    (raw as? NSNumber).map(\.doubleValue).flatMap { $0.isFinite && $0 >= 0 ? $0 : nil }
  }

  static func tokens(_ value: Double) -> String {
    func trimmed(_ number: Double, _ unit: String) -> String {
      let text = String(format: number < 10 ? "%.1f" : "%.0f", number)
      return (text.hasSuffix(".0") ? String(text.dropLast(2)) : text) + unit
    }
    if value < 1_000 { return String(Int(value.rounded())) }
    return value >= 1_000_000 ? trimmed(value / 1_000_000, "M") : trimmed(value / 1_000, "k")
  }
}
