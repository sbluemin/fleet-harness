import Foundation
import Combine

// MARK: - Console Status, Usage/Quota, Model Roster, Release Notes DTOs

struct SettingsConsoleStatusInfo: Equatable, Sendable {
  let name: String
  let workspaces: Int
  let version: String
  let channel: String
  let updateAvailable: Bool
  let latestVersion: String?
  let shellUpdateRequired: Bool
  let updatePolicy: ConsoleUpdatePolicy?
  let port: Int
  let portMode: String
  let requestedPort: Int?
  let effectivePort: Int
  let portHonored: Bool
}

struct SettingsUpdateCheckResult: Equatable, Sendable {
  let updateAvailable: Bool
  let latestVersion: String?
  let shellUpdateRequired: Bool
  let updatePolicy: ConsoleUpdatePolicy?
}

struct SettingsQuotaWindowRisk: Equatable, Sendable {
  let cadence: String?
  let elapsedFraction: Double?
  let paceRatio: Double?
  let projectedExhaustionAt: Double?
  let pressure: String?
}

struct SettingsQuotaWindow: Identifiable, Equatable, Sendable {
  let id: String
  let windowId: String
  let scope: String?
  let label: String?
  let usedPercent: Double?
  let resetsAt: Double?
  let pressure: String?
  /// Restates the other windows, so it must not count as a limit of its own.
  let isAggregate: Bool
  let risk: SettingsQuotaWindowRisk?

  init(
    id: String,
    windowId: String,
    scope: String?,
    label: String?,
    usedPercent: Double?,
    resetsAt: Double?,
    pressure: String?,
    isAggregate: Bool = false,
    risk: SettingsQuotaWindowRisk? = nil
  ) {
    self.id = id
    self.windowId = windowId
    self.scope = scope
    self.label = label
    self.usedPercent = usedPercent
    self.resetsAt = resetsAt
    self.pressure = pressure
    self.isAggregate = isAggregate
    self.risk = risk
  }
}

struct SettingsQuotaResetCredits: Equatable, Sendable {
  let available: Int
  let nextExpiresAt: Double?
}

struct SettingsQuotaProviderBlock: Equatable, Sendable {
  let httpStatus: Int
  let reason: String
  let at: Double?
}

struct SettingsQuotaSpend: Equatable, Sendable {
  let currency: String
  let spent: String
  let budget: String?
  let usedPercent: Double?
}

struct SettingsQuotaCreditBalance: Equatable, Sendable {
  let unlimited: Bool
  let balance: String?
  let overageLimitReached: Bool
}

struct SettingsQuotaProvider: Identifiable, Equatable, Sendable {
  let id: String
  let status: String
  let plan: String?
  let cycleDays: Int?
  let windows: [SettingsQuotaWindow]
  let credits: SettingsQuotaResetCredits?
  let spend: SettingsQuotaSpend?
  let block: SettingsQuotaProviderBlock?
  let creditBalance: SettingsQuotaCreditBalance?
  let fetchedAt: Double?
  let message: String?

  init(
    id: String,
    status: String,
    plan: String?,
    cycleDays: Int? = nil,
    windows: [SettingsQuotaWindow],
    credits: SettingsQuotaResetCredits? = nil,
    spend: SettingsQuotaSpend?,
    block: SettingsQuotaProviderBlock? = nil,
    creditBalance: SettingsQuotaCreditBalance?,
    fetchedAt: Double?,
    message: String?
  ) {
    self.id = id
    self.status = status
    self.plan = plan
    self.cycleDays = cycleDays
    self.windows = windows
    self.credits = credits
    self.spend = spend
    self.block = block
    self.creditBalance = creditBalance
    self.fetchedAt = fetchedAt
    self.message = message
  }

  var hasReadableWindows: Bool {
    (status == "ok" || status == "stale")
      && (!windows.isEmpty || spend != nil || creditBalance != nil || (credits?.available ?? 0) > 0)
  }
}

struct SettingsCodexAccountRow: Identifiable, Equatable, Sendable {
  let id: String
  let primary: Bool
  let shortTag: String
  let email: String?
  let workspace: String?
  let quota: SettingsQuotaProvider
  let refreshing: Bool

  var needsLogin: Bool {
    quota.status == "expired" || quota.status == "signed_out" || quota.status == "not_connected"
  }
}

struct SettingsProviderAccounts: Equatable, Sendable {
  let revision: Int
  let snapshotSeq: Int
  let selectedId: String?
  let rows: [SettingsCodexAccountRow]
}

struct SettingsQuotaSummary: Equatable, Sendable {
  let providers: [SettingsQuotaProvider]
  let codexSelectedId: String?
  let codexAccounts: [SettingsCodexAccountRow]
  let codexAccountsMeta: SettingsProviderAccounts?
  let claudeAccounts: SettingsProviderAccounts?

  init(
    providers: [SettingsQuotaProvider],
    codexSelectedId: String?,
    codexAccounts: [SettingsCodexAccountRow],
    codexAccountsMeta: SettingsProviderAccounts? = nil,
    claudeAccounts: SettingsProviderAccounts? = nil
  ) {
    self.providers = providers
    self.codexSelectedId = codexSelectedId
    self.codexAccounts = codexAccounts
    self.codexAccountsMeta = codexAccountsMeta
    self.claudeAccounts = claudeAccounts
  }

  func accounts(for providerId: String) -> SettingsProviderAccounts? {
    switch providerId {
    case "claude": return claudeAccounts
    case "codex":
      if let codexAccountsMeta { return codexAccountsMeta }
      if !codexAccounts.isEmpty || codexSelectedId != nil {
        return SettingsProviderAccounts(revision: 0, snapshotSeq: 0, selectedId: codexSelectedId, rows: codexAccounts)
      }
      return nil
    default: return nil
    }
  }
}

enum SettingsQuotaSeverity: Equatable, Sendable {
  case normal
  case warning
  case critical
}

enum SettingsClaudeConnectError: Equatable, Sendable {
  case migrationPending
  case accountConflict
  case failed
}

enum SettingsQuotaRules {
  static let paceElevatedThreshold: Double = 1.1
  static let warningThresholdPercent: Double = 70.0
  static let criticalThresholdPercent: Double = 90.0

  static func isHiddenAntigravityWindow(_ window: SettingsQuotaWindow) -> Bool {
    if let scope = window.scope, scope.hasPrefix("pool:") {
      return scope == "pool:claude-and-gpt-models"
    }
    let label = window.label ?? ""
    return label.range(
      of: #"^Claude and GPT models(?:$| - )"#,
      options: [.regularExpression, .caseInsensitive]
    ) != nil
  }

  static func filteredProvider(_ provider: SettingsQuotaProvider) -> SettingsQuotaProvider {
    guard provider.id == "antigravity", !provider.windows.isEmpty else { return provider }
    let visible = provider.windows.filter { !isHiddenAntigravityWindow($0) }
    guard visible.count != provider.windows.count else { return provider }
    return SettingsQuotaProvider(
      id: provider.id,
      status: provider.status,
      plan: provider.plan,
      cycleDays: provider.cycleDays,
      windows: visible,
      credits: provider.credits,
      spend: provider.spend,
      block: provider.block,
      creditBalance: provider.creditBalance,
      fetchedAt: provider.fetchedAt,
      message: provider.message
    )
  }

  static func localPercentSeverity(_ percent: Double?) -> SettingsQuotaSeverity {
    guard let percent, percent.isFinite else { return .normal }
    if percent >= criticalThresholdPercent { return .critical }
    if percent >= warningThresholdPercent { return .warning }
    return .normal
  }

  static func severity(for window: SettingsQuotaWindow) -> SettingsQuotaSeverity {
    switch window.risk?.pressure ?? window.pressure {
    case "critical": return .critical
    case "elevated": return .warning
    case "ok": return .normal
    default: return localPercentSeverity(window.usedPercent)
    }
  }

  /// Mirrors Console `commodore-routing-pool.tsx` (`modelQuotaStatus`):
  /// a model rests when any binding non-aggregate measured window has `critical` severity.
  static func isModelResting(
    provider: SettingsQuotaProvider?,
    quotaScopes: [String]?
  ) -> Bool {
    guard let provider, provider.status == "ok" || provider.status == "stale" else {
      return false
    }
    return provider.windows.contains { window in
      guard !window.isAggregate,
            let used = window.usedPercent,
            used.isFinite else {
        return false
      }
      if let scope = window.scope {
        guard quotaScopes?.contains(scope) == true else { return false }
      }
      return severity(for: window) == .critical
    }
  }

  private static let claudeNativeFamilies: Set<String> = ["fable", "opus", "sonnet", "haiku"]

  static func canonicalModelId(_ id: String) -> String {
    var value = id.trimmingCharacters(in: .whitespacesAndNewlines)
    let legacyPrefix = "claude-gateway--"
    let claudeScope = "claude--"
    let oneMillionMarker = "[1m]"
    let claudeOneMillionSuffix = "-1m"
    if value.hasPrefix(legacyPrefix) {
      let scoped = String(value.dropFirst(legacyPrefix.count))
      if !scoped.contains("--") || scoped.hasPrefix(claudeScope) { return value }
      value = scoped
      if value.hasSuffix(oneMillionMarker) {
        value = String(value.dropLast(oneMillionMarker.count))
      }
    }
    if value.hasPrefix(claudeScope) {
      let alias = String(value.dropFirst(claudeScope.count))
      let family = alias.hasSuffix(claudeOneMillionSuffix)
        ? String(alias.dropLast(claudeOneMillionSuffix.count))
        : alias
      if alias.hasSuffix(claudeOneMillionSuffix) || claudeNativeFamilies.contains(family) {
        return "\(family)\(oneMillionMarker)"
      }
      return value
    }
    if claudeNativeFamilies.contains(value) {
      return "\(value)\(oneMillionMarker)"
    }
    return value
  }

  static func quotaScopes(forModelId modelId: String, in groups: [SettingsModelGroup]) -> [String]? {
    let wanted = canonicalModelId(modelId)
    for group in groups {
      for row in group.rows {
        let candidate = canonicalModelId(row.launchModel ?? row.id)
        if candidate == wanted || canonicalModelId(row.id) == wanted {
          return row.quotaScopes
        }
      }
    }
    return nil
  }

  static func elapsedMarkPercent(for window: SettingsQuotaWindow) -> Double? {
    guard let fraction = window.risk?.elapsedFraction, fraction.isFinite else { return nil }
    return max(0.0, min(100.0, (fraction * 100.0).rounded()))
  }

  static func projectedSpan(for window: SettingsQuotaWindow, nowMs: Double) -> (left: Double, width: Double)? {
    guard let exhaustAt = window.risk?.projectedExhaustionAt,
          exhaustAt.isFinite,
          exhaustAt > nowMs,
          let used = window.usedPercent,
          used.isFinite else {
      return nil
    }
    let left = max(0.0, min(100.0, used))
    guard left < 100.0 else { return nil }
    return (left: left, width: 100.0 - left)
  }

  static func riskNote(for window: SettingsQuotaWindow, nowMs: Double, strings: SettingsStrings) -> String? {
    guard let risk = window.risk else { return nil }
    if let exhaustAt = risk.projectedExhaustionAt, exhaustAt.isFinite, exhaustAt > nowMs {
      return strings.usageExhaustsIn(strings.usageCountdownText(remainingMs: exhaustAt - nowMs))
    }
    let pressure = risk.pressure ?? window.pressure
    if let pace = risk.paceRatio, pace.isFinite, pace >= paceElevatedThreshold, pressure != "ok" {
      let rounded = (pace * 10.0).rounded() / 10.0
      let formatted = rounded.truncatingRemainder(dividingBy: 1.0) == 0
        ? String(Int(rounded))
        : String(format: "%.1f", rounded)
      return strings.usagePace(formatted)
    }
    return nil
  }

  static func parseBudgetInput(_ raw: String) -> String? {
    var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.hasPrefix("$") { text.removeFirst() }
    text = text.replacingOccurrences(of: ",", with: "")
    guard text.range(of: #"^\d{1,9}(?:\.\d{1,12})?$"#, options: .regularExpression) != nil else {
      return nil
    }
    guard let amount = Double(text), amount.isFinite, amount > 0 else { return nil }
    return text
  }

  static func formatUsd(_ raw: String, localeIdentifier: String) -> String {
    guard let amount = Double(raw), amount.isFinite else { return "$\(raw)" }
    let magnitude = abs(amount)
    let maxDigits = amount == 0 ? 2 : (magnitude < 0.0001 ? 8 : (magnitude < 0.01 ? 6 : 2))
    let formatter = NumberFormatter()
    formatter.numberStyle = .currency
    formatter.currencyCode = "USD"
    formatter.currencySymbol = "$"
    formatter.locale = Locale(identifier: localeIdentifier)
    formatter.minimumFractionDigits = 2
    formatter.maximumFractionDigits = maxDigits
    return formatter.string(from: NSNumber(value: amount)) ?? "$\(raw)"
  }

  static func needsAccountLogin(provider: String, row: SettingsCodexAccountRow) -> Bool {
    let status = row.quota.status
    return status == "expired" || status == "signed_out" || (provider == "codex" && status == "not_connected")
  }

  static func mergeAntigravity(
    previous: SettingsQuotaProvider?,
    incoming: SettingsQuotaProvider?,
    nowMs: Double = Date().timeIntervalSince1970 * 1000.0
  ) -> SettingsQuotaProvider {
    if let incoming,
       incoming.status == "signed_out"
        || incoming.status == "not_connected"
        || incoming.status == "expired"
        || incoming.status == "no_subscription" {
      return incoming
    }
    let message = incoming?.message
    if incoming == nil || (incoming?.status == "error" && incoming?.windows.isEmpty == true && incoming?.fetchedAt == nil) {
      if let previous {
        let remaining = previous.windows.filter { $0.resetsAt == nil || ($0.resetsAt ?? 0) > nowMs }
        if !remaining.isEmpty {
          return SettingsQuotaProvider(
            id: previous.id,
            status: "stale",
            plan: previous.plan,
            cycleDays: previous.cycleDays,
            windows: remaining,
            credits: previous.credits,
            spend: previous.spend,
            block: previous.block,
            creditBalance: previous.creditBalance,
            fetchedAt: previous.fetchedAt,
            message: message ?? previous.message
          )
        }
      }
      return SettingsQuotaProvider(
        id: "antigravity",
        status: "error",
        plan: nil,
        windows: [],
        spend: nil,
        creditBalance: nil,
        fetchedAt: nil,
        message: message
      )
    }
    return incoming!
  }

  static func accountDisplayLabels(
    row: SettingsCodexAccountRow,
    rows: [SettingsCodexAccountRow],
    fallbackTag: (String) -> String
  ) -> (label: String, detail: String, fullName: String) {
    let label = row.email ?? fallbackTag(row.shortTag)
    let ambiguous = rows.contains { other in
      other.id != row.id
        && other.email?.lowercased() == row.email?.lowercased()
        && (row.workspace == nil || other.workspace == nil || other.workspace == row.workspace)
    }
    var identityParts: [String] = [label]
    if let ws = row.workspace, !ws.isEmpty { identityParts.append(ws) }
    if row.email != nil && ambiguous { identityParts.append(row.shortTag) }
    var detailParts = Array(identityParts.dropFirst())
    if let plan = row.quota.plan, !plan.isEmpty { detailParts.append(plan) }
    return (
      label: label,
      detail: detailParts.joined(separator: " · "),
      fullName: identityParts.joined(separator: " · ")
    )
  }
}

struct SettingsCodexAccountSelectResult: Equatable, Sendable {
  let summary: SettingsQuotaSummary
  let revalidating: Bool
}

enum SettingsCodexAccountSelectError: Equatable, Sendable {
  case accountsChanged
  case failed
}

struct SettingsModelRow: Identifiable, Equatable, Sendable {
  let id: String
  let label: String
  let launchModel: String?
  let contextWindow: Int?
  let efforts: [String]
  let quotaScopes: [String]

  init(
    id: String,
    label: String,
    launchModel: String?,
    contextWindow: Int?,
    efforts: [String],
    quotaScopes: [String] = []
  ) {
    self.id = id
    self.label = label
    self.launchModel = launchModel
    self.contextWindow = contextWindow
    self.efforts = efforts
    self.quotaScopes = quotaScopes
  }
}

struct SettingsModelGroup: Identifiable, Equatable, Sendable {
  let id: String
  let label: String
  let rows: [SettingsModelRow]
}

enum SettingsModelSpeed: String, Equatable, Sendable, CaseIterable {
  case standard = "standard"
  case fast = "fast"
  case ultrafast = "ultrafast"

  var wireTier: String? {
    switch self {
    case .standard: return nil
    case .fast: return "fast"
    case .ultrafast: return "ultrafast"
    }
  }
}

struct SettingsModelPoolEntry: Identifiable, Equatable, Sendable {
  let id: String
  /// `nil` means all supported effort levels in the model's ladder are enabled.
  let efforts: [String]?
  /// `nil` means standard speed.
  let speed: SettingsModelSpeed?

  var effectiveSpeed: SettingsModelSpeed {
    speed ?? .standard
  }
}

struct SettingsModelCatalogModel: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
  let contextWindow: Int?
  let fast: Bool
  let ultrafast: Bool
  let description: String?
  let effortLevels: [String]
  /// Published score per effort. An effort without a score has no key.
  var intelligence: [String: Double] = [:]

  var supportedSpeeds: [SettingsModelSpeed] {
    var result: [SettingsModelSpeed] = [.standard]
    if fast { result.append(.fast) }
    if ultrafast { result.append(.ultrafast) }
    return result
  }
}

struct SettingsModelCatalogProvider: Identifiable, Equatable, Sendable {
  let id: String
  let models: [SettingsModelCatalogModel]
}

struct SettingsModelPoolState: Equatable, Sendable {
  let models: [SettingsModelPoolEntry]
  let providerPriority: [String]

  static let empty = SettingsModelPoolState(models: [], providerPriority: [])
}

enum SettingsCompactCeiling: Equatable, Hashable, Sendable {
  case auto
  case early
  case late
  case custom(Int)
}

enum SettingsCompactTimingRules {
  static let earlyPercent = 88
  static let latePercent = 97
  static let customMin = 70
  static let customMax = 99
  static let autoReserveTokens = 16_000
  static let crowdReserveTokens = 8_000
  static let defaultPreviewWindow = 500_000

  static func clampCustom(_ percent: Int) -> Int {
    min(customMax, max(customMin, percent))
  }

  static func compactAtTokens(window: Int, ceiling: SettingsCompactCeiling) -> Int {
    switch ceiling {
    case .auto:
      return max(0, window - autoReserveTokens)
    case .early:
      return Int(floor(Double(window) * Double(earlyPercent) / 100.0))
    case .late:
      return Int(floor(Double(window) * Double(latePercent) / 100.0))
    case .custom(let pct):
      return Int(floor(Double(window) * Double(clampCustom(pct)) / 100.0))
    }
  }

  static func shownPercent(window: Int, ceiling: SettingsCompactCeiling) -> Int {
    guard window > 0 else { return 0 }
    let at = compactAtTokens(window: window, ceiling: ceiling)
    return Int((Double(at) * 100.0 / Double(window)).rounded())
  }

  static func isCrowded(window: Int, ceiling: SettingsCompactCeiling) -> Bool {
    let at = compactAtTokens(window: window, ceiling: ceiling)
    let pct = shownPercent(window: window, ceiling: ceiling)
    return at >= window - crowdReserveTokens || pct >= customMax
  }

  static func isLateBeforeAuto(window: Int, ceiling: SettingsCompactCeiling) -> Bool {
    let lateAt = compactAtTokens(window: window, ceiling: .late)
    let autoAt = compactAtTokens(window: window, ceiling: .auto)
    guard lateAt < autoAt else { return false }
    return ceiling == .late || ceiling == .custom(latePercent)
  }

  static func formatTokens(_ n: Int) -> String {
    if n >= 1_000_000 {
      let m = Double(n) / 1_000_000.0
      if m.truncatingRemainder(dividingBy: 1.0) == 0 {
        return "\(Int(m))M"
      }
      var formatted = String(format: "%.2f", m)
      while formatted.hasSuffix("0") { formatted.removeLast() }
      if formatted.hasSuffix(".") { formatted.removeLast() }
      return "\(formatted)M"
    }
    return "\(Int((Double(n) / 1000.0).rounded()))K"
  }
}

struct SettingsModelPoolUndo: Identifiable, Equatable, Sendable {
  let id: UUID
  let modelId: String
  let modelName: String
  let entry: SettingsModelPoolEntry
  let index: Int
  let droppedPriorityIndex: Int?
  let droppedPriorityProviderId: String?
}

struct SettingsModelAuthProvider: Identifiable, Equatable, Sendable {
  var id: String { provider }
  let provider: String
  let displayName: String
  let signedIn: Bool
}

struct SettingsModelAuthState: Equatable, Sendable {
  let providers: [SettingsModelAuthProvider]

  func provider(_ id: String) -> SettingsModelAuthProvider? {
    providers.first(where: { $0.provider == id })
  }
}

enum SettingsOAuthProvider: String, CaseIterable, Equatable, Hashable, Sendable {
  case claude
  case codex
}

enum SettingsOAuthIntent: Equatable, Sendable {
  case primary
  case add
  case reauth(id: String)
}

enum SettingsOAuthFailure: Equatable, Sendable {
  case denied
  case expired
  case failed
  case duplicateAccount
  case accountMismatch
}

enum SettingsOAuthPhase: Equatable, Sendable {
  case idle
  case starting
  case pending(
    loginId: String,
    userCode: String,
    codeInUrl: Bool,
    pasteSupported: Bool,
    url: URL?,
    expiresAt: Double,
    intent: SettingsOAuthIntent?
  )
  case failed(reason: SettingsOAuthFailure, intent: SettingsOAuthIntent?)
  case signedIn
}

struct SettingsOAuthStartResponse: Equatable, Sendable {
  let loginId: String
  let userCode: String
  let verificationUri: String
  let verificationUriComplete: String?
  let pasteSupported: Bool
  let expiresAt: Double
}

struct SettingsOAuthStatusResponse: Equatable, Sendable {
  let state: String
  let code: String?
}

enum SettingsLoginCodeResult: Equatable, Sendable {
  case accepted
  case invalid
  case failed
}

enum SettingsOAuthRules {
  /// Only `https://` URLs with a non-empty host may be opened in the system browser.
  static func safeExternalURL(_ raw: String?) -> URL? {
    guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
    guard let components = URLComponents(string: raw),
          components.scheme?.lowercased() == "https",
          let host = components.host, !host.isEmpty else {
      return nil
    }
    return components.url
  }
}

enum SettingsModelCatalogSearch {
  static func matches(
    query: String,
    providerId: String,
    providerName: String,
    modelName: String,
    modelId: String
  ) -> Bool {
    let tokens = SettingsSearchEngine.tokenize(query)
    return SettingsSearchEngine.matches(tokens: tokens, parts: [providerId, providerName, modelName, modelId])
  }
}

struct SettingsCliRuntimeManualCommands: Equatable, Sendable {
  let install: String
  let update: String
  let altInstall: String?
}

struct SettingsCliRuntimeItem: Identifiable, Equatable, Sendable {
  let id: String
  let command: String
  let status: String
  let installedVersion: String?
  let latestVersion: String?
  let manualCommands: SettingsCliRuntimeManualCommands?
}

struct SettingsCliRuntimesSnapshot: Equatable, Sendable {
  let platform: String
  let canManage: Bool
  let checkedAt: Double
  let runtimes: [SettingsCliRuntimeItem]
}

struct SettingsAgentSettings: Equatable, Sendable {
  let modelPool: SettingsModelPoolState
  let catalogProviders: [SettingsModelCatalogProvider]
  let modelLogin: [String: String?]
  /// Recommended score per role. Older servers do not send it.
  var roleThresholds: [String: Double]
  let compactCeiling: SettingsCompactCeiling

  init(
    modelPool: SettingsModelPoolState,
    catalogProviders: [SettingsModelCatalogProvider],
    modelLogin: [String: String?],
    roleThresholds: [String: Double] = [:],
    compactCeiling: SettingsCompactCeiling = .auto
  ) {
    self.modelPool = modelPool
    self.catalogProviders = catalogProviders
    self.modelLogin = modelLogin
    self.roleThresholds = roleThresholds
    self.compactCeiling = compactCeiling
  }

  var catalogModelMap: [String: SettingsModelCatalogModel] {
    var map: [String: SettingsModelCatalogModel] = [:]
    for provider in catalogProviders {
      for model in provider.models {
        map[model.id] = model
      }
    }
    return map
  }

  var catalogProviderByModelId: [String: String] {
    var map: [String: String] = [:]
    for provider in catalogProviders {
      for model in provider.models {
        map[model.id] = provider.id
      }
    }
    return map
  }
}

enum SettingsRoutingPoolRules {
  static let providerOrder: [String] = ["claude", "codex", "antigravity", "anthropic"]
  static let baseEfforts: Set<String> = ["low", "medium"]
  static let optInEfforts: [String] = ["high", "xhigh", "max", "persistent"]

  static func providerRank(_ providerId: String) -> Int {
    providerOrder.firstIndex(of: providerId) ?? providerOrder.count
  }

  /// Matches `isProviderCatalogVisible` in `fleet-protocol/features/models/runtime/src/model-family.ts`.
  static func isProviderVisible(status: String?, provider: String) -> Bool {
    if provider == "claude" && status == "not_connected" { return true }
    return status != "signed_out" && status != "not_connected"
  }

  static func providerId(forModelId modelId: String, catalog: [String: String]) -> String? {
    if let found = catalog[modelId] { return found }
    guard let range = modelId.range(of: "--") else { return nil }
    let prefix = String(modelId[..<range.lowerBound])
    return prefix.isEmpty ? nil : prefix
  }

  /// Matches `canonicalEffortSelection` in `model-family.ts`.
  /// Returns `nil` when `ladder` is empty, or when the canonical selection is empty or equals the full ladder.
  static func canonicalEffortSelection(ladder: [String], selected: [String]?) -> [String]? {
    guard !ladder.isEmpty else { return nil }
    let chosen = selected ?? ladder
    let opted = Set(optInEfforts.filter { chosen.contains($0) })
    let next = ladder.filter { baseEfforts.contains($0) || opted.contains($0) }
    if next.isEmpty || next.count == ladder.count { return nil }
    return next
  }

  /// Default when adding a model: include up through `high` (omitting `efforts` if that equals the full ladder).
  static func defaultEffortSelection(ladder: [String]) -> [String]? {
    canonicalEffortSelection(ladder: ladder, selected: ["high"])
  }

  static func addModel(
    _ pool: SettingsModelPoolState,
    model: SettingsModelCatalogModel
  ) -> SettingsModelPoolState {
    if pool.models.contains(where: { $0.id == model.id }) { return pool }
    let entry = SettingsModelPoolEntry(
      id: model.id,
      efforts: defaultEffortSelection(ladder: model.effortLevels),
      speed: nil
    )
    return SettingsModelPoolState(
      models: pool.models + [entry],
      providerPriority: pool.providerPriority
    )
  }

  static func removeModel(
    _ pool: SettingsModelPoolState,
    modelId: String,
    catalogProviders: [String: String]
  ) -> SettingsModelPoolState {
    guard pool.models.contains(where: { $0.id == modelId }) else { return pool }
    let remaining = pool.models.filter { $0.id != modelId }
    let removedProvider = providerId(forModelId: modelId, catalog: catalogProviders)
    let stillHasProvider = removedProvider.map { target in
      remaining.contains { providerId(forModelId: $0.id, catalog: catalogProviders) == target }
    } ?? false
    let nextPriority: [String]
    if let removedProvider, !stillHasProvider {
      nextPriority = pool.providerPriority.filter { $0 != removedProvider }
    } else {
      nextPriority = pool.providerPriority
    }
    return SettingsModelPoolState(models: remaining, providerPriority: nextPriority)
  }

  static func toggleEffort(
    _ pool: SettingsModelPoolState,
    modelId: String,
    level: String,
    ladder: [String]
  ) -> SettingsModelPoolState {
    guard optInEfforts.contains(level), ladder.contains(level), !ladder.isEmpty else { return pool }
    guard let index = pool.models.firstIndex(where: { $0.id == modelId }) else { return pool }
    let current = pool.models[index]
    let exposed = current.efforts ?? ladder
    let turnOn = !exposed.contains(level)
    let opted = optInEfforts.filter { $0 == level ? turnOn : exposed.contains($0) }
    let base = ladder.filter { !optInEfforts.contains($0) }
    let nextEfforts = canonicalEffortSelection(ladder: ladder, selected: base + opted)
    var nextModels = pool.models
    nextModels[index] = SettingsModelPoolEntry(
      id: current.id,
      efforts: nextEfforts,
      speed: current.speed
    )
    return SettingsModelPoolState(models: nextModels, providerPriority: pool.providerPriority)
  }

  static func setSpeed(
    _ pool: SettingsModelPoolState,
    modelId: String,
    speed: SettingsModelSpeed,
    model: SettingsModelCatalogModel?
  ) -> SettingsModelPoolState {
    guard let index = pool.models.firstIndex(where: { $0.id == modelId }) else { return pool }
    switch speed {
    case .standard:
      break
    case .fast:
      guard model?.fast == true else { return pool }
    case .ultrafast:
      guard model?.ultrafast == true else { return pool }
    }
    let current = pool.models[index]
    let nextSpeed: SettingsModelSpeed? = (speed == .standard) ? nil : speed
    guard current.speed != nextSpeed else { return pool }
    var nextModels = pool.models
    nextModels[index] = SettingsModelPoolEntry(
      id: current.id,
      efforts: current.efforts,
      speed: nextSpeed
    )
    return SettingsModelPoolState(models: nextModels, providerPriority: pool.providerPriority)
  }

  static func toggleProviderPriority(
    _ pool: SettingsModelPoolState,
    providerId: String
  ) -> SettingsModelPoolState {
    let nextPriority: [String]
    if pool.providerPriority.contains(providerId) {
      nextPriority = pool.providerPriority.filter { $0 != providerId }
    } else {
      nextPriority = pool.providerPriority + [providerId]
    }
    return SettingsModelPoolState(models: pool.models, providerPriority: nextPriority)
  }

  /// Swaps a model with the previous (`direction < 0`) or next (`direction > 0`) entry belonging to the same provider,
  /// leaving all other providers' entries in their original indices.
  static func moveModelWithinProvider(
    _ pool: SettingsModelPoolState,
    modelId: String,
    direction: Int,
    catalogProviders: [String: String]
  ) -> SettingsModelPoolState {
    guard direction != 0,
          let provider = providerId(forModelId: modelId, catalog: catalogProviders) else {
      return pool
    }
    let indices = pool.models.indices.filter {
      providerId(forModelId: pool.models[$0].id, catalog: catalogProviders) == provider
    }
    guard let pos = indices.firstIndex(where: { pool.models[$0].id == modelId }) else { return pool }
    let targetPos = pos + (direction < 0 ? -1 : 1)
    guard indices.indices.contains(targetPos) else { return pool }
    var nextModels = pool.models
    nextModels.swapAt(indices[pos], indices[targetPos])
    return SettingsModelPoolState(models: nextModels, providerPriority: pool.providerPriority)
  }
}

struct SettingsReleaseNoteItem: Equatable, Sendable {
  let text: String
  let product: String?
}

struct SettingsReleaseNoteSection: Identifiable, Equatable, Sendable {
  let id: String
  let heading: String
  let items: [SettingsReleaseNoteItem]
}

enum ReleaseTab: String, Sendable {
  case overview, cli = "fleet-cli", console = "fleet-console", desktop = "fleet-desktop"
  case mobile = "fleet-mobile", all, other

  var product: String? { self == .all || self == .other ? nil : rawValue }
}

struct SettingsReleaseNote: Identifiable, Equatable, Sendable {
  let id: String
  let version: String
  let date: String?
  let localizationFallback: Bool
  let sections: [SettingsReleaseNoteSection]

  var tabs: [ReleaseTab] {
    let products = Set(sections.flatMap(\.items).map(\.product))
    let matches = [ReleaseTab.cli, .console, .desktop, .mobile].filter { products.contains($0.rawValue) }
    if matches.isEmpty { return [.overview, .all] }
    return [.overview] + matches + (products.contains(nil) ? [.other] : [])
  }

  func filteredSections(_ tab: ReleaseTab) -> [SettingsReleaseNoteSection] {
    guard tab != .overview else { return [] }
    return sections.compactMap { section in
      let items = section.items.filter { $0.product == tab.product }
      guard !items.isEmpty else { return nil }
      return SettingsReleaseNoteSection(id: section.id, heading: section.heading, items: items)
    }
  }
}

// MARK: - Strict JSON Codecs

enum SettingsConsoleExtrasCodecError: Error, Equatable, Sendable {
  case httpStatus(Int, message: String?)
  case invalidJSON
  case invalidPayload
}

enum SettingsConsoleExtrasCodec {
  private static let defaultProviderOrder: [String] = [
    "claude", "codex", "antigravity", "anthropic",
  ]

  static func decodeConsoleStatus(status: Int, body: Data) throws -> SettingsConsoleStatusInfo {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let name = obj["name"] as? String,
          let version = obj["version"] as? String else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return SettingsConsoleStatusInfo(
      name: name,
      workspaces: (obj["workspaces"] as? NSNumber)?.intValue ?? 0,
      version: version,
      channel: (obj["channel"] as? String) ?? "unknown",
      updateAvailable: (obj["updateAvailable"] as? Bool) ?? false,
      latestVersion: obj["latestVersion"] as? String,
      shellUpdateRequired: (obj["shellUpdateRequired"] as? Bool) ?? false,
      updatePolicy: ConsoleUpdatePolicy.parse(obj["updatePolicy"]),
      port: (obj["port"] as? NSNumber)?.intValue ?? 0,
      portMode: (obj["portMode"] as? String) ?? "dynamic",
      requestedPort: (obj["requestedPort"] as? NSNumber)?.intValue,
      effectivePort: (obj["effectivePort"] as? NSNumber)?.intValue
        ?? (obj["port"] as? NSNumber)?.intValue ?? 0,
      portHonored: (obj["portHonored"] as? Bool) ?? true
    )
  }

  static func decodeUpdateCheck(status: Int, body: Data) throws -> SettingsUpdateCheckResult {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let updateAvailable = obj["updateAvailable"] as? Bool else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return SettingsUpdateCheckResult(
      updateAvailable: updateAvailable,
      latestVersion: obj["latestVersion"] as? String,
      shellUpdateRequired: (obj["shellUpdateRequired"] as? Bool) ?? false,
      updatePolicy: ConsoleUpdatePolicy.parse(obj["updatePolicy"])
    )
  }

  static func decodeQuotaSummary(status: Int, body: Data) throws -> SettingsQuotaSummary {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body) else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return try decodeQuotaSummaryObject(obj)
  }

  static func decodeCodexAccountSelect(status: Int, body: Data) throws -> SettingsCodexAccountSelectResult {
    try decodeProviderAccountSelect(status: status, body: body, provider: "codex")
  }

  static func decodeProviderAccountSelect(
    status: Int,
    body: Data,
    provider: String
  ) throws -> SettingsCodexAccountSelectResult {
    try assertSuccess(status: status, body: body)
    let accountsKey = provider == "claude" ? "claudeAccounts" : "codexAccounts"
    guard let obj = try parseObject(body),
          let providersObj = obj["providers"] as? [String: Any],
          providersObj[provider] as? [String: Any] != nil,
          obj[accountsKey] as? [String: Any] != nil else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    let summary = try decodeQuotaSummaryObject(obj)
    let revalidating = (obj["revalidating"] as? Bool) ?? false
    return SettingsCodexAccountSelectResult(summary: summary, revalidating: revalidating)
  }

  static func decodeQuotaProvider(status: Int, body: Data, id: String) throws -> SettingsQuotaProvider {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let rawStatus = obj["status"] as? String,
          ["ok", "not_connected", "signed_out", "expired", "no_subscription", "stale", "error"].contains(rawStatus) else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return decodeProvider(id: id, object: obj)
  }

  private static func decodeAccountsBlock(
    _ accountsObj: [String: Any],
    providerId: String
  ) -> SettingsProviderAccounts {
    let revision = (accountsObj["revision"] as? NSNumber)?.intValue ?? 0
    let snapshotSeq = (accountsObj["snapshotSeq"] as? NSNumber)?.intValue ?? 0
    let selectedId = accountsObj["selectedId"] as? String
    var rows: [SettingsCodexAccountRow] = []
    if let rawRows = accountsObj["rows"] as? [[String: Any]] {
      for row in rawRows {
        guard let id = row["id"] as? String,
              let quotaObj = row["quota"] as? [String: Any] else { continue }
        rows.append(
          SettingsCodexAccountRow(
            id: id,
            primary: (row["primary"] as? Bool) ?? false,
            shortTag: (row["shortTag"] as? String) ?? id,
            email: row["email"] as? String,
            workspace: row["workspace"] as? String,
            quota: decodeProvider(id: providerId, object: quotaObj),
            refreshing: (row["refreshing"] as? Bool) ?? false
          )
        )
      }
    }
    return SettingsProviderAccounts(
      revision: revision,
      snapshotSeq: snapshotSeq,
      selectedId: selectedId,
      rows: rows
    )
  }

  private static func decodeQuotaSummaryObject(_ obj: [String: Any]) throws -> SettingsQuotaSummary {
    guard let providersObj = obj["providers"] as? [String: Any] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }

    var providers: [SettingsQuotaProvider] = []
    for id in defaultProviderOrder {
      if let raw = providersObj[id] as? [String: Any] {
        providers.append(decodeProvider(id: id, object: raw))
      } else if id == "antigravity" {
        providers.append(
          SettingsQuotaProvider(
            id: id,
            status: "not_connected",
            plan: nil,
            windows: [],
            spend: nil,
            creditBalance: nil,
            fetchedAt: nil,
            message: nil
          )
        )
      }
    }

    let codexAccountsMeta: SettingsProviderAccounts? = (obj["codexAccounts"] as? [String: Any])
      .map { decodeAccountsBlock($0, providerId: "codex") }
    let claudeAccounts: SettingsProviderAccounts? = (obj["claudeAccounts"] as? [String: Any])
      .map { decodeAccountsBlock($0, providerId: "claude") }

    return SettingsQuotaSummary(
      providers: providers,
      codexSelectedId: codexAccountsMeta?.selectedId,
      codexAccounts: codexAccountsMeta?.rows ?? [],
      codexAccountsMeta: codexAccountsMeta,
      claudeAccounts: claudeAccounts
    )
  }

  static func decodeModelRoster(status: Int, body: Data) throws -> [SettingsModelGroup] {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let rosterArray = obj["roster"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    var groups: [SettingsModelGroup] = []
    for groupObj in rosterArray {
      guard let id = groupObj["id"] as? String,
            let rawRows = groupObj["rows"] as? [[String: Any]] else { continue }
      let label = (groupObj["label"] as? String)
        ?? (groupObj["title"] as? String)
        ?? id
      var rows: [SettingsModelRow] = []
      for rowObj in rawRows {
        guard let rowId = rowObj["id"] as? String else { continue }
        let rowLabel = (rowObj["label"] as? String) ?? rowId
        let launchObj = rowObj["launch"] as? [String: Any]
        let launchModel = launchObj?["model"] as? String
        let contextWindow = (rowObj["contextWindow"] as? NSNumber)?.intValue
        var efforts: [String] = []
        if let chips = rowObj["chips"] as? [[String: Any]] {
          efforts = chips.compactMap { $0["id"] as? String }
        }
        let quotaScopes = (rowObj["quotaScopes"] as? [String]) ?? []
        rows.append(
          SettingsModelRow(
            id: rowId,
            label: rowLabel,
            launchModel: launchModel,
            contextWindow: contextWindow,
            efforts: efforts,
            quotaScopes: quotaScopes
          )
        )
      }
      if !rows.isEmpty {
        groups.append(SettingsModelGroup(id: id, label: label, rows: rows))
      }
    }
    return groups
  }

  static func decodeAgentSettings(status: Int, body: Data) throws -> SettingsAgentSettings {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let catalogObj = obj["modelCatalog"] as? [String: Any],
          let rawProviders = catalogObj["providers"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }

    var indexedProviders: [(index: Int, provider: SettingsModelCatalogProvider)] = []
    for (idx, providerObj) in rawProviders.enumerated() {
      guard let providerId = providerObj["id"] as? String, !providerId.isEmpty else { continue }
      let rawModels = (providerObj["models"] as? [[String: Any]]) ?? []
      var models: [SettingsModelCatalogModel] = []
      for modelObj in rawModels {
        guard let modelId = modelObj["id"] as? String, !modelId.isEmpty else { continue }
        let name = (modelObj["name"] as? String) ?? modelId
        let contextWindow = (modelObj["contextWindow"] as? NSNumber)?.intValue
        let fast = (modelObj["fast"] as? Bool) ?? false
        let ultrafast = (modelObj["ultrafast"] as? Bool) ?? false
        let description = modelObj["description"] as? String
        var effortLevels: [String] = []
        if let effortObj = modelObj["effort"] as? [String: Any],
           let levels = effortObj["levels"] as? [String] {
          effortLevels = levels.filter { !$0.isEmpty }
        }
        models.append(
          SettingsModelCatalogModel(
            id: modelId,
            name: name,
            contextWindow: contextWindow,
            fast: fast,
            ultrafast: ultrafast,
            description: description,
            effortLevels: effortLevels,
            intelligence: ((modelObj["intelligence"] as? [String: Any]) ?? [:]).compactMapValues { ($0 as? NSNumber)?.doubleValue }
          )
        )
      }
      indexedProviders.append((idx, SettingsModelCatalogProvider(id: providerId, models: models)))
    }
    let catalogProviders = indexedProviders
      .sorted { lhs, rhs in
        let lRank = SettingsRoutingPoolRules.providerRank(lhs.provider.id)
        let rRank = SettingsRoutingPoolRules.providerRank(rhs.provider.id)
        if lRank != rRank { return lRank < rRank }
        return lhs.index < rhs.index
      }
      .map(\.provider)

    var poolModels: [SettingsModelPoolEntry] = []
    var providerPriority: [String] = []
    if let poolObj = obj["modelPool"] as? [String: Any] {
      if let rawModels = poolObj["models"] as? [[String: Any]] {
        for entryObj in rawModels {
          guard let id = entryObj["id"] as? String, !id.isEmpty else { continue }
          var efforts: [String]? = nil
          if let rawEfforts = entryObj["efforts"] as? [String] {
            let cleaned = rawEfforts.filter { !$0.isEmpty }
            if !cleaned.isEmpty { efforts = cleaned }
          }
          let speed: SettingsModelSpeed?
          if let rawSpeed = entryObj["speed"] as? String {
            switch rawSpeed {
            case "fast": speed = .fast
            case "ultrafast": speed = .ultrafast
            default: speed = nil
            }
          } else if (entryObj["fast"] as? Bool) == true {
            speed = .fast
          } else {
            speed = nil
          }
          poolModels.append(SettingsModelPoolEntry(id: id, efforts: efforts, speed: speed))
        }
      }
      if let rawPriority = poolObj["providerPriority"] as? [String] {
        var seen: Set<String> = []
        for id in rawPriority where !id.isEmpty && seen.insert(id).inserted {
          providerPriority.append(id)
        }
      }
    }

    var modelLogin: [String: String?] = [:]
    if let loginObj = obj["modelLogin"] as? [String: Any] {
      for (providerId, rawStatus) in loginObj {
        if let statusString = rawStatus as? String {
          modelLogin[providerId] = statusString
        } else {
          modelLogin[providerId] = nil
        }
      }
    }

    let compactCeiling: SettingsCompactCeiling
    if let rawString = obj["compactCeiling"] as? String {
      switch rawString {
      case "early": compactCeiling = .early
      case "late": compactCeiling = .late
      default: compactCeiling = .auto
      }
    } else if let rawNumber = obj["compactCeiling"] as? NSNumber,
              CFGetTypeID(rawNumber) != CFBooleanGetTypeID(),
              let intVal = Int(exactly: rawNumber.doubleValue),
              (SettingsCompactTimingRules.customMin...SettingsCompactTimingRules.customMax).contains(intVal) {
      compactCeiling = .custom(intVal)
    } else {
      compactCeiling = .auto
    }

    return SettingsAgentSettings(
      modelPool: SettingsModelPoolState(models: poolModels, providerPriority: providerPriority),
      catalogProviders: catalogProviders,
      modelLogin: modelLogin,
      roleThresholds: ((catalogObj["roleThresholds"] as? [String: Any]) ?? [:]).compactMapValues { ($0 as? NSNumber)?.doubleValue },
      compactCeiling: compactCeiling
    )
  }

  static func encodeCompactCeilingUpdate(_ ceiling: SettingsCompactCeiling) throws -> Data {
    let value: Any
    switch ceiling {
    case .auto: value = NSNull()
    case .early: value = "early"
    case .late: value = "late"
    case .custom(let pct): value = SettingsCompactTimingRules.clampCustom(pct)
    }
    return try JSONSerialization.data(withJSONObject: ["compactCeiling": value], options: [.sortedKeys])
  }

  static func decodeModelAuthState(status: Int, body: Data) throws -> SettingsModelAuthState {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body) else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return try decodeModelAuthObject(obj)
  }

  static func decodeModelAuthMutation(status: Int, body: Data) throws -> SettingsModelAuthState {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let stateObj = obj["state"] as? [String: Any] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return try decodeModelAuthObject(stateObj)
  }

  private static func decodeModelAuthObject(_ obj: [String: Any]) throws -> SettingsModelAuthState {
    guard let rawProviders = obj["providers"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    var providers: [SettingsModelAuthProvider] = []
    for item in rawProviders {
      guard let provider = item["provider"] as? String,
            let displayName = item["displayName"] as? String,
            let signedIn = item["signedIn"] as? Bool else {
        throw SettingsConsoleExtrasCodecError.invalidPayload
      }
      providers.append(SettingsModelAuthProvider(provider: provider, displayName: displayName, signedIn: signedIn))
    }
    return SettingsModelAuthState(providers: providers)
  }

  static func decodeOAuthStart(status: Int, body: Data) throws -> SettingsOAuthStartResponse {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let loginId = obj["loginId"] as? String, !loginId.isEmpty,
          let userCode = obj["userCode"] as? String,
          let verificationUri = obj["verificationUri"] as? String,
          let expiresAt = (obj["expiresAt"] as? NSNumber)?.doubleValue, expiresAt.isFinite else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    let verificationUriComplete = obj["verificationUriComplete"] as? String
    let pasteSupported = (obj["pasteSupported"] as? Bool) ?? true
    return SettingsOAuthStartResponse(
      loginId: loginId,
      userCode: userCode,
      verificationUri: verificationUri,
      verificationUriComplete: verificationUriComplete,
      pasteSupported: pasteSupported,
      expiresAt: expiresAt
    )
  }

  static func decodeOAuthStatus(status: Int, body: Data) throws -> SettingsOAuthStatusResponse {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let state = obj["state"] as? String else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return SettingsOAuthStatusResponse(state: state, code: obj["code"] as? String)
  }

  static func decodeCliRuntimes(status: Int, body: Data) throws -> SettingsCliRuntimesSnapshot {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let platform = obj["platform"] as? String,
          let canManage = obj["canManage"] as? Bool,
          let checkedAt = (obj["checkedAt"] as? NSNumber)?.doubleValue,
          let rawRuntimes = obj["runtimes"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    var runtimes: [SettingsCliRuntimeItem] = []
    for item in rawRuntimes {
      guard let id = item["id"] as? String,
            let command = item["command"] as? String,
            let itemStatus = item["status"] as? String else { continue }
      let installedVersion = item["installedVersion"] as? String
      let latestVersion = item["latestVersion"] as? String
      var manualCommands: SettingsCliRuntimeManualCommands? = nil
      if let cmdObj = item["manualCommands"] as? [String: Any],
         let install = cmdObj["install"] as? String,
         let update = cmdObj["update"] as? String {
        manualCommands = SettingsCliRuntimeManualCommands(
          install: install,
          update: update,
          altInstall: cmdObj["altInstall"] as? String
        )
      }
      runtimes.append(
        SettingsCliRuntimeItem(
          id: id,
          command: command,
          status: itemStatus,
          installedVersion: installedVersion,
          latestVersion: latestVersion,
          manualCommands: manualCommands
        )
      )
    }
    return SettingsCliRuntimesSnapshot(
      platform: platform,
      canManage: canManage,
      checkedAt: checkedAt,
      runtimes: runtimes
    )
  }

  /// Encodes a single-key `PUT /api/v1/agent/settings` payload:
  /// `{"modelPool": {"models": [...], "providerPriority": [...]}}`.
  /// Never emits `modelPool: null` or the legacy `fast` key.
  static func encodeModelPoolUpdate(
    _ pool: SettingsModelPoolState,
    catalog: [String: SettingsModelCatalogModel] = [:]
  ) throws -> Data {
    var encodedModels: [[String: Any]] = []
    for entry in pool.models {
      var dict: [String: Any] = ["id": entry.id]
      if let catalogModel = catalog[entry.id] {
        if !catalogModel.effortLevels.isEmpty,
           let canonical = SettingsRoutingPoolRules.canonicalEffortSelection(
             ladder: catalogModel.effortLevels,
             selected: entry.efforts
           ) {
          dict["efforts"] = canonical
        }
        if let speed = entry.speed, let tier = speed.wireTier {
          let supported = (speed == .fast && catalogModel.fast) || (speed == .ultrafast && catalogModel.ultrafast)
          if supported {
            dict["speed"] = tier
          }
        }
      } else {
        if let efforts = entry.efforts, !efforts.isEmpty {
          dict["efforts"] = efforts
        }
        if let tier = entry.speed?.wireTier {
          dict["speed"] = tier
        }
      }
      encodedModels.append(dict)
    }

    let payload: [String: Any] = [
      "modelPool": [
        "models": encodedModels,
        "providerPriority": pool.providerPriority,
      ],
    ]
    return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
  }

  static func decodeReleaseNotes(status: Int, body: Data) throws -> (notes: [SettingsReleaseNote], stale: Bool) {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let notesArray = obj["notes"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    var notes: [SettingsReleaseNote] = []
    for (idx, noteObj) in notesArray.enumerated() {
      guard let version = noteObj["version"] as? String else { continue }
      let date = noteObj["date"] as? String
      var sections: [SettingsReleaseNoteSection] = []
      if let rawSections = noteObj["sections"] as? [[String: Any]] {
        for (sIdx, secObj) in rawSections.enumerated() {
          guard let heading = secObj["heading"] as? String else { continue }
          let rawItems = secObj["items"] as? [Any] ?? []
          let items: [SettingsReleaseNoteItem] = rawItems.compactMap { item in
            if let text = item as? String { return SettingsReleaseNoteItem(text: text, product: nil) }
            guard let dict = item as? [String: Any], let text = dict["text"] as? String else { return nil }
            return SettingsReleaseNoteItem(text: text, product: dict["product"] as? String)
          }
          if !items.isEmpty {
            sections.append(
              SettingsReleaseNoteSection(
                id: "\(version)-\(heading)-\(sIdx)",
                heading: heading,
                items: items
              )
            )
          }
        }
      }
      notes.append(
        SettingsReleaseNote(
          id: "\(version)-\(idx)",
          version: version,
          date: date,
          localizationFallback: noteObj["localizationFallback"] as? Bool ?? false,
          sections: sections
        )
      )
    }
    return (notes, obj["stale"] as? Bool ?? false)
  }

  private static func decodeProvider(id: String, object: [String: Any]) -> SettingsQuotaProvider {
    let status = (object["status"] as? String) ?? "error"
    let plan = object["plan"] as? String
    let cycleDays = (object["cycleDays"] as? NSNumber)?.intValue
    let fetchedAt = (object["fetchedAt"] as? NSNumber)?.doubleValue
    let message = object["message"] as? String

    var windows: [SettingsQuotaWindow] = []
    if let rawWindows = object["windows"] as? [[String: Any]] {
      for (index, win) in rawWindows.enumerated() {
        let winId = (win["id"] as? String) ?? "window"
        let scope = win["scope"] as? String
        let label = win["label"] as? String
        let usedPercent = (win["usedPercent"] as? NSNumber)?.doubleValue
        let resetsAt = (win["resetsAt"] as? NSNumber)?.doubleValue
        let isAggregate = (win["isAggregate"] as? Bool) ?? false
        var risk: SettingsQuotaWindowRisk? = nil
        var pressure: String? = nil
        if let riskObj = win["risk"] as? [String: Any] {
          pressure = riskObj["pressure"] as? String
          risk = SettingsQuotaWindowRisk(
            cadence: riskObj["cadence"] as? String,
            elapsedFraction: (riskObj["elapsedFraction"] as? NSNumber)?.doubleValue,
            paceRatio: (riskObj["paceRatio"] as? NSNumber)?.doubleValue,
            projectedExhaustionAt: (riskObj["projectedExhaustionAt"] as? NSNumber)?.doubleValue,
            pressure: pressure
          )
        }
        windows.append(
          SettingsQuotaWindow(
            id: "\(id)-\(winId)-\(scope ?? label ?? String(index))-\(index)",
            windowId: winId,
            scope: scope,
            label: label,
            usedPercent: usedPercent,
            resetsAt: resetsAt,
            pressure: pressure,
            isAggregate: isAggregate,
            risk: risk
          )
        )
      }
    }

    var credits: SettingsQuotaResetCredits? = nil
    if let creditsObj = object["credits"] as? [String: Any],
       let available = (creditsObj["available"] as? NSNumber)?.intValue {
      credits = SettingsQuotaResetCredits(
        available: available,
        nextExpiresAt: (creditsObj["nextExpiresAt"] as? NSNumber)?.doubleValue
      )
    }

    var spend: SettingsQuotaSpend? = nil
    if let spendObj = object["spend"] as? [String: Any],
       let spent = spendObj["spent"] as? String {
      spend = SettingsQuotaSpend(
        currency: (spendObj["currency"] as? String) ?? "USD",
        spent: spent,
        budget: spendObj["budget"] as? String,
        usedPercent: (spendObj["usedPercent"] as? NSNumber)?.doubleValue
      )
    }

    var block: SettingsQuotaProviderBlock? = nil
    if let blockObj = object["block"] as? [String: Any],
       let reason = blockObj["reason"] as? String {
      block = SettingsQuotaProviderBlock(
        httpStatus: (blockObj["httpStatus"] as? NSNumber)?.intValue ?? 400,
        reason: reason,
        at: (blockObj["at"] as? NSNumber)?.doubleValue
      )
    }

    var creditBalance: SettingsQuotaCreditBalance? = nil
    if let cbObj = object["creditBalance"] as? [String: Any] {
      creditBalance = SettingsQuotaCreditBalance(
        unlimited: (cbObj["unlimited"] as? Bool) ?? false,
        balance: cbObj["balance"] as? String,
        overageLimitReached: (cbObj["overageLimitReached"] as? Bool) ?? false
      )
    }

    return SettingsQuotaProvider(
      id: id,
      status: status,
      plan: plan,
      cycleDays: cycleDays,
      windows: windows,
      credits: credits,
      spend: spend,
      block: block,
      creditBalance: creditBalance,
      fetchedAt: fetchedAt,
      message: message
    )
  }

  private static func assertSuccess(status: Int, body: Data) throws {
    guard (200..<300).contains(status) else {
      let message = (try? parseObject(body))?["error"] as? String
      throw SettingsConsoleExtrasCodecError.httpStatus(status, message: message)
    }
  }

  private static func parseObject(_ data: Data) throws -> [String: Any]? {
    let raw: Any
    do {
      raw = try JSONSerialization.jsonObject(with: data, options: [])
    } catch {
      throw SettingsConsoleExtrasCodecError.invalidJSON
    }
    return raw as? [String: Any]
  }
}

// MARK: - Transport Port

protocol SettingsConsoleExtrasTransportPort: Sendable {
  func fetchConsoleStatus(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func checkConsoleUpdates(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func fetchQuotaSummary(session: SettingsBoundSession, force: Bool) async throws -> SettingsHTTPResponse
  func refreshAntigravityQuota(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func connectQuota(
    session: SettingsBoundSession,
    provider: String,
    connected: Bool,
    accountId: String
  ) async throws -> SettingsHTTPResponse
  func saveAnthropicBudget(session: SettingsBoundSession, usd: String?) async throws -> SettingsHTTPResponse
  func selectCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse
  func selectClaudeAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse
  func logoutCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse
  func startOAuthLogin(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    intent: SettingsOAuthIntent?
  ) async throws -> SettingsHTTPResponse
  func pollOAuthLoginStatus(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    loginId: String
  ) async throws -> SettingsHTTPResponse
  func cancelOAuthLogin(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    loginId: String
  ) async throws -> SettingsHTTPResponse
  func pasteClaudeLoginCode(
    session: SettingsBoundSession,
    loginId: String,
    code: String
  ) async throws -> SettingsHTTPResponse
  func fetchModelAuthState(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func putAnthropicApiKey(session: SettingsBoundSession, apiKey: String) async throws -> SettingsHTTPResponse
  func deleteAnthropicApiKey(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func fetchCliRuntimes(session: SettingsBoundSession, refresh: Bool) async throws -> SettingsHTTPResponse
  func fetchModelRoster(session: SettingsBoundSession, target: String) async throws -> SettingsHTTPResponse
  func fetchAgentSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func updateAgentSettings(session: SettingsBoundSession, body: Data) async throws -> SettingsHTTPResponse
  func fetchReleaseNotes(session: SettingsBoundSession, locale: String) async throws -> SettingsHTTPResponse
}

final class ConsoleSessionExtrasTransport: SettingsConsoleExtrasTransportPort, @unchecked Sendable {
  private let resolveHandle: @MainActor (SettingsSessionIdentity) -> ConsoleSessionHandle?

  init(resolveHandle: @escaping @MainActor (SettingsSessionIdentity) -> ConsoleSessionHandle?) {
    self.resolveHandle = resolveHandle
  }

  func fetchConsoleStatus(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readConsoleStatus()
    }
  }

  func checkConsoleUpdates(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.post(.updatesCheck, body: Data("{}".utf8))
    }
  }

  func fetchQuotaSummary(session: SettingsBoundSession, force: Bool) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readQuotaSummary(force: force)
    }
  }

  func refreshAntigravityQuota(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.post(.quotaAntigravityRefresh, body: Data("{}".utf8))
    }
  }

  func connectQuota(
    session: SettingsBoundSession,
    provider: String,
    connected: Bool,
    accountId: String
  ) async throws -> SettingsHTTPResponse {
    let body = try JSONSerialization.data(
      withJSONObject: ["provider": provider, "connected": connected, "id": accountId],
      options: []
    )
    return try await perform(session: session) { handle in
      try await handle.post(.quotaConnect, body: body)
    }
  }

  func saveAnthropicBudget(session: SettingsBoundSession, usd: String?) async throws -> SettingsHTTPResponse {
    let payload: [String: Any] = ["usd": usd ?? NSNull()]
    let body = try JSONSerialization.data(withJSONObject: payload, options: [])
    return try await perform(session: session) { handle in
      try await handle.post(.quotaAnthropicBudget, body: body)
    }
  }

  func selectCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse {
    let body = try JSONSerialization.data(withJSONObject: ["id": accountId], options: [])
    return try await perform(session: session) { handle in
      try await handle.post(.quotaCodexSelect, body: body)
    }
  }

  func selectClaudeAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse {
    let body = try JSONSerialization.data(withJSONObject: ["id": accountId], options: [])
    return try await perform(session: session) { handle in
      try await handle.post(.quotaClaudeSelect, body: body)
    }
  }

  func logoutCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse {
    let body = try JSONSerialization.data(withJSONObject: ["id": accountId], options: [])
    return try await perform(session: session) { handle in
      try await handle.post(.quotaCodexLogout, body: body)
    }
  }

  func startOAuthLogin(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    intent: SettingsOAuthIntent?
  ) async throws -> SettingsHTTPResponse {
    let route: ConsoleRoute = (provider == .claude) ? .quotaClaudeStart : .quotaCodexStart
    let bodyObject: [String: Any]
    switch intent {
    case .add:
      bodyObject = ["mode": "add"]
    case .reauth(let id):
      bodyObject = ["mode": "reauth", "id": id]
    case .primary, .none:
      bodyObject = [:]
    }
    let body = try JSONSerialization.data(withJSONObject: bodyObject, options: [])
    return try await perform(session: session) { handle in
      try await handle.post(route, body: body)
    }
  }

  func pollOAuthLoginStatus(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    loginId: String
  ) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readProviderLoginStatus(provider: provider.rawValue, loginId: loginId)
    }
  }

  func cancelOAuthLogin(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    loginId: String
  ) async throws -> SettingsHTTPResponse {
    let route: ConsoleRoute = (provider == .claude) ? .quotaClaudeCancel : .quotaCodexCancel
    let body = try JSONSerialization.data(withJSONObject: ["loginId": loginId], options: [])
    return try await perform(session: session) { handle in
      try await handle.post(route, body: body)
    }
  }

  func pasteClaudeLoginCode(
    session: SettingsBoundSession,
    loginId: String,
    code: String
  ) async throws -> SettingsHTTPResponse {
    let body = try JSONSerialization.data(withJSONObject: ["loginId": loginId, "code": code], options: [])
    return try await perform(session: session) { handle in
      try await handle.post(.quotaClaudePaste, body: body)
    }
  }

  func fetchModelAuthState(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readModelAuthState()
    }
  }

  func putAnthropicApiKey(session: SettingsBoundSession, apiKey: String) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.putAnthropicApiKey(apiKey)
    }
  }

  func deleteAnthropicApiKey(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.deleteAnthropicApiKey()
    }
  }

  func fetchCliRuntimes(session: SettingsBoundSession, refresh: Bool) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readCliRuntimes(refresh: refresh)
    }
  }

  func fetchModelRoster(session: SettingsBoundSession, target: String) async throws -> SettingsHTTPResponse {
    let safeTarget = (target == "agent") ? "agent" : "launch"
    return try await perform(session: session) { handle in
      try await handle.readModelRoster(target: safeTarget)
    }
  }

  func fetchAgentSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readAgentSettings()
    }
  }

  func updateAgentSettings(session: SettingsBoundSession, body: Data) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.writeAgentSettings(body)
    }
  }

  func fetchReleaseNotes(session: SettingsBoundSession, locale: String) async throws -> SettingsHTTPResponse {
    let safeLocale = (locale == "ko") ? "ko" : "en"
    return try await perform(session: session) { handle in
      try await handle.readReleaseNotes(locale: safeLocale)
    }
  }

  @MainActor
  private func perform(
    session: SettingsBoundSession,
    operation: @MainActor (ConsoleSessionHandle) async throws -> ConsoleJSONResponse
  ) async throws -> SettingsHTTPResponse {
    guard !Task.isCancelled,
          session.canAccessDisplaySettings,
          let handle = resolveHandle(session.identity),
          handle.isValid,
          handle.accessGrade == .full,
          handle.activeConsoleId == session.identity.consoleId,
          handle.accountKey == session.identity.accountKey,
          handle.sessionKey == session.identity.sessionKey else {
      throw CancellationError()
    }
    let response = try await operation(handle)
    guard !Task.isCancelled,
          handle.isValid,
          handle.accessGrade == .full,
          resolveHandle(session.identity) === handle,
          session.canAccessDisplaySettings else {
      throw CancellationError()
    }
    return SettingsHTTPResponse(status: response.status, body: response.body)
  }
}

// MARK: - Store

@MainActor
final class ConsoleExtrasStore: ObservableObject {
  @Published private(set) var consoleStatus: SettingsConsoleStatusInfo?
  @Published private(set) var statusLoading: Bool = false
  @Published private(set) var statusError: String?

  @Published private(set) var updateState: ConsoleUpdateState = .idle
  private var updates: ConsoleUpdateTransport?
  private var watch: ConsoleUpdateWatch?
  var updateInFlight: Bool { updateState.busy }

  @Published private(set) var updateChecking: Bool = false
  @Published private(set) var updateCheckResult: SettingsUpdateCheckResult?
  @Published private(set) var updateCheckError: String?

  @Published private(set) var quotaSummary: SettingsQuotaSummary?
  @Published private(set) var quotaCheckedAt: Double?
  @Published private(set) var quotaLoading: Bool = false
  @Published private(set) var quotaError: String?
  @Published private(set) var antigravityRefreshing: Bool = false
  @Published private(set) var codexSelectingAccountId: String?
  @Published private(set) var codexSelectError: SettingsCodexAccountSelectError?
  @Published private(set) var claudeSelectingAccountId: String?
  @Published private(set) var claudeSelectError: SettingsCodexAccountSelectError?
  @Published private(set) var claudeConnectBusy: Bool = false
  @Published private(set) var claudeConnectError: SettingsClaudeConnectError?
  @Published private(set) var codexLoggingOutAccountId: String?

  @Published private(set) var modelGroups: [SettingsModelGroup] = []
  @Published private(set) var modelsLoaded: Bool = false
  @Published private(set) var modelsLoading: Bool = false
  @Published private(set) var modelsError: String?

  @Published private(set) var agentSettings: SettingsAgentSettings?
  @Published private(set) var agentSettingsLoading: Bool = false
  @Published private(set) var agentSettingsSaving: Bool = false
  @Published private(set) var agentSettingsError: String?
  @Published private(set) var pendingPoolUndo: SettingsModelPoolUndo?
  @Published private(set) var compactCeilingSaving: Bool = false
  @Published private(set) var compactCeilingError: String?

  @Published private(set) var modelAuthState: SettingsModelAuthState?
  @Published private(set) var modelAuthLoading: Bool = false
  @Published private(set) var modelAuthBusy: Bool = false
  @Published private(set) var modelAuthError: String?

  @Published private(set) var oauthPhases: [SettingsOAuthProvider: SettingsOAuthPhase] = [
    .claude: .idle,
    .codex: .idle,
  ]

  @Published private(set) var cliRuntimes: SettingsCliRuntimesSnapshot?
  @Published private(set) var cliRuntimesLoading: Bool = false
  @Published private(set) var cliRuntimesError: String?

  @Published private(set) var releaseNotes: [SettingsReleaseNote] = []
  @Published private(set) var releaseNotesStale = false
  @Published private(set) var releaseNotesLocale: String?
  @Published private(set) var releaseNotesLoading: Bool = false
  @Published private(set) var releaseNotesError: String?

  @Published private(set) var sessionEpoch: UInt64 = 0

  private let transport: any SettingsConsoleExtrasTransportPort
  private var boundSession: SettingsBoundSession?
  private var observedSessionAccessGrade: SettingsAccessGrade?
  private var tasks: [String: Task<Void, Never>] = [:]
  private var agentSettingsRequestToken: UInt64 = 0
  private var quotaSummarySeq: UInt64 = 0
  private var quotaInvalidatedAt: UInt64 = 0
  private var awaitingAccountBaseline: Set<String> = []
  private var antigravityLatest: (seq: UInt64, dto: SettingsQuotaProvider)?
  private var oauthGeneration: [SettingsOAuthProvider: UInt64] = [.claude: 0, .codex: 0]
  private var usageScreenActiveCount: Int = 0
  private var modelsScreenActiveCount: Int = 0

  init(transport: any SettingsConsoleExtrasTransportPort) {
    self.transport = transport
  }

  deinit {
    for task in tasks.values { task.cancel() }
  }

  var canWrite: Bool {
    boundSession?.canAccessDisplaySettings == true
  }

  var isReadOnlySession: Bool {
    observedSessionAccessGrade == .monitoring || !canWrite
  }

  var isQuotaBusy: Bool {
    quotaLoading
      || antigravityRefreshing
      || codexSelectingAccountId != nil
      || claudeSelectingAccountId != nil
      || codexLoggingOutAccountId != nil
  }

  var effectiveUpdateAvailable: Bool {
    updateCheckResult?.updateAvailable ?? consoleStatus?.updateAvailable ?? false
  }

  var effectiveLatestVersion: String? {
    if let updateCheckResult { return updateCheckResult.latestVersion }
    return consoleStatus?.latestVersion
  }

  private var policy: ConsoleUpdatePolicy? {
    if let updateCheckResult { return updateCheckResult.updatePolicy }
    return consoleStatus?.updatePolicy
  }

  var updateBlock: String? {
    if observedSessionAccessGrade == .monitoring { return "monitoring_read_only" }
    if consoleStatus?.channel == "local" { return "local_channel" }
    if updateCheckResult?.shellUpdateRequired ?? consoleStatus?.shellUpdateRequired ?? false {
      return "shell_update_required"
    }
    if let block = policy?.block { return block }
    if policy?.manager == "unavailable" { return "manager_unavailable" }
    if policy?.manager == "unsupported" { return "shell_update_required" }
    if effectiveUpdateAvailable && (policy?.offerId == nil || effectiveLatestVersion == nil) {
      return "invalid_update_response"
    }
    return nil
  }

  var updateOffer: ConsoleUpdateOffer? {
    guard updateState == .idle, canWrite, updates != nil, !updateChecking, !statusLoading,
          updateCheckError == nil, statusError == nil, effectiveUpdateAvailable,
          updateBlock == nil, let policy, policy.operationId == nil, let id = policy.offerId,
          let version = consoleStatus?.version, let target = effectiveLatestVersion,
          !target.isEmpty, target != version else { return nil }
    return ConsoleUpdateOffer(id: id, epoch: sessionEpoch, from: version, target: target, policy: policy)
  }

  var mobileAppVersion: String? {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    return (short?.isEmpty == false) ? short : nil
  }

  func setUsageScreenActive(_ active: Bool) {
    usageScreenActiveCount = max(0, usageScreenActiveCount + (active ? 1 : -1))
  }

  func setModelsScreenActive(_ active: Bool) {
    modelsScreenActiveCount = max(0, modelsScreenActiveCount + (active ? 1 : -1))
  }

  func handleLiveServerEvent(_ channel: String) {
    switch channel {
    case "reconnected":
      // Console process restarts reset in-memory snapshotSeq; accept the next account snapshot as baseline.
      quotaSummarySeq &+= 1
      quotaInvalidatedAt = quotaSummarySeq
      antigravityLatest = nil
      awaitingAccountBaseline = ["claude", "codex"]
      guard canWrite else { return }
      if case .unconfirmed = updateState, let watch {
        // The Console may return after the silence budget. Resume reads without sending another apply.
        follow(watch, resume: true)
      }
      if usageScreenActiveCount > 0 {
        Task { [weak self] in await self?.loadQuotaSummary(force: false, background: true) }
      }
      if modelsScreenActiveCount > 0 {
        Task { [weak self] in await self?.loadAgentSettings(force: true) }
      }
    case "models:roster-changed", "model-roster:changed":
      guard canWrite else { return }
      if usageScreenActiveCount > 0 {
        Task { [weak self] in await self?.loadQuotaSummary(force: false, background: true) }
      }
      if modelsScreenActiveCount > 0 {
        Task { [weak self] in await self?.loadAgentSettings(force: true) }
      }
    case "cli-auth-changed":
      guard canWrite else { return }
      if usageScreenActiveCount > 0 {
        Task { [weak self] in await self?.loadQuotaSummary(force: false, background: true) }
      }
      if modelsScreenActiveCount > 0 {
        Task { [weak self] in
          async let a: Void = self?.loadAgentSettings(force: true) ?? ()
          async let b: Void = self?.loadModelAuth(force: true) ?? ()
          _ = await (a, b)
        }
      }
    case "models:cli-runtimes:changed":
      guard canWrite else { return }
      if modelsScreenActiveCount > 0 && cliRuntimes != nil {
        Task { [weak self] in await self?.loadCliRuntimes(refresh: false, force: true) }
      }
    default:
      break
    }
  }

  func syncSession(_ session: SettingsBoundSession?, updates: ConsoleUpdateTransport? = nil) {
    if session?.identity == boundSession?.identity,
       (session?.canAccessDisplaySettings ?? false) == (boundSession?.canAccessDisplaySettings ?? false),
       session?.identity.accessGrade == observedSessionAccessGrade {
      return
    }
    for task in tasks.values { task.cancel() }
    tasks.removeAll()
    sessionEpoch &+= 1
    observedSessionAccessGrade = session?.identity.accessGrade
    boundSession = (session?.canAccessDisplaySettings == true) ? session : nil
    self.updates = boundSession == nil ? nil : updates
    watch = nil
    updateState = .idle
    consoleStatus = nil
    statusLoading = false
    statusError = nil
    updateChecking = false
    updateCheckResult = nil
    updateCheckError = nil
    quotaSummary = nil
    quotaCheckedAt = nil
    quotaLoading = false
    quotaError = nil
    antigravityRefreshing = false
    codexSelectingAccountId = nil
    codexSelectError = nil
    claudeSelectingAccountId = nil
    claudeSelectError = nil
    claudeConnectBusy = false
    claudeConnectError = nil
    codexLoggingOutAccountId = nil
    quotaSummarySeq &+= 1
    quotaInvalidatedAt = quotaSummarySeq
    awaitingAccountBaseline.removeAll()
    antigravityLatest = nil
    modelGroups = []
    modelsLoaded = false
    modelsLoading = false
    modelsError = nil
    agentSettings = nil
    agentSettingsLoading = false
    agentSettingsSaving = false
    agentSettingsError = nil
    pendingPoolUndo = nil
    compactCeilingSaving = false
    compactCeilingError = nil
    agentSettingsRequestToken &+= 1
    modelAuthState = nil
    modelAuthLoading = false
    modelAuthBusy = false
    modelAuthError = nil
    oauthPhases = [.claude: .idle, .codex: .idle]
    oauthGeneration = [.claude: (oauthGeneration[.claude] ?? 0) &+ 1, .codex: (oauthGeneration[.codex] ?? 0) &+ 1]
    cliRuntimes = nil
    cliRuntimesLoading = false
    cliRuntimesError = nil
    releaseNotes = []
    releaseNotesStale = false
    releaseNotesLocale = nil
    releaseNotesLoading = false
    releaseNotesError = nil
  }

  func quotaSummaryLine(strings: SettingsStrings) -> String? {
    guard let summary = quotaSummary else { return nil }
    for rawProvider in summary.providers {
      let provider = SettingsQuotaRules.filteredProvider(rawProvider)
      guard provider.hasReadableWindows else { continue }
      if let window = provider.windows.first(where: { $0.usedPercent != nil }),
         let pct = window.usedPercent {
        let label = Self.windowTitle(window, strings: strings)
        let rounded = Int(max(0, min(100, pct)).rounded())
        return "\(label) \(strings.usageUsedPercent(rounded))"
      }
    }
    return nil
  }

  static func windowTitle(_ window: SettingsQuotaWindow, strings: SettingsStrings) -> String {
    if let label = window.label, !label.isEmpty { return label }
    switch window.windowId {
    case "session": return strings.usageSessionWindow
    case "weekly": return strings.usageWeeklyWindow
    case "daily": return strings.usageDailyWindow
    case "monthly": return strings.usageMonthlyWindow
    case "cycle": return strings.usageCycleWindow
    default: return window.scope ?? window.windowId
    }
  }

  func loadConsoleStatus(force: Bool = false) async {
    guard !updateInFlight, !updateChecking else { return }
    if !force && (consoleStatus != nil || statusLoading) { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["status"]?.cancel()
    statusLoading = true
    statusError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchConsoleStatus(session: session)
        let decoded = try SettingsConsoleExtrasCodec.decodeConsoleStatus(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.consoleStatus = decoded
        self.statusError = nil
        self.statusLoading = false
        self.updateCheckResult = nil
        self.joinUpdateIfNeeded()
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.statusError = Self.formatError(error)
        self.statusLoading = false
      }
    }
    tasks["status"] = task
    await task.value
  }

  func checkForUpdates() async {
    guard !updateChecking, !updateInFlight, !statusLoading,
          let session = boundSession, session.canAccessDisplaySettings else { return }
    if case .unconfirmed = updateState, let watch {
      follow(watch, resume: true)
      return
    }
    if consoleStatus == nil || statusError != nil {
      await loadConsoleStatus(force: true)
      guard boundSession?.identity == session.identity, statusError == nil, !updateInFlight else { return }
    }
    guard updateBlock != "local_channel" else { return }
    updateState = .idle
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["updateCheck"]?.cancel()
    updateChecking = true
    updateCheckError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response: SettingsHTTPResponse
        if let updates = self.updates {
          response = try await updates(.check)
        } else {
          response = try await self.transport.checkConsoleUpdates(session: session)
        }
        let decoded = try SettingsConsoleExtrasCodec.decodeUpdateCheck(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.updateCheckResult = decoded
        self.updateCheckError = nil
        self.updateChecking = false
        self.joinUpdateIfNeeded()
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.updateCheckError = ConsoleUpdateProblem.code(for: error)
        self.updateChecking = false
      }
    }
    tasks["updateCheck"] = task
    await task.value
  }

  func applyUpdate(_ confirmed: ConsoleUpdateOffer) {
    guard confirmed == updateOffer, let updates else { return }
    follow(ConsoleUpdateWatch(send: updates, offer: confirmed))
  }

  private func joinUpdateIfNeeded() {
    guard let id = policy?.operationId, let updates, !updateInFlight, canWrite else { return }
    follow(ConsoleUpdateWatch(send: updates, operationId: id))
  }

  private func follow(_ next: ConsoleUpdateWatch, resume: Bool = false) {
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    tasks["updateProgress"]?.cancel()
    watch = next
    statusError = nil
    updateCheckError = nil
    updateState = .running(resume ? "verifying" : "preparing")
    tasks["updateProgress"] = Task { [weak self] in
      do {
        if !resume {
          let state = try await next.start()
          guard !Task.isCancelled, self?.isCurrent(session.identity, epoch: epoch) == true else { return }
          self?.updateState = state
        }
        var recheck = resume
        while !Task.isCancelled, self?.isCurrent(session.identity, epoch: epoch) == true {
          let (state, status) = try await next.poll(recheck: recheck)
          recheck = false
          guard !Task.isCancelled, self?.isCurrent(session.identity, epoch: epoch) == true else { return }
          if let status {
            self?.consoleStatus = status
            self?.updateCheckResult = nil
          }
          self?.updateState = state
          if !state.busy {
            if case .unconfirmed = state { return }
            self?.watch = nil
            return
          }
          try await Task.sleep(for: .milliseconds(1500))
        }
      } catch {
        guard !Task.isCancelled, self?.isCurrent(session.identity, epoch: epoch) == true else { return }
        let reason = ConsoleUpdateProblem.code(for: error)
        if resume {
          self?.updateState = .unconfirmed(reason)
        } else {
          self?.watch = nil
          self?.updateState = .failed(reason)
        }
      }
    }
  }

  func loadQuotaSummary(force: Bool = false, background: Bool = false) async {
    if !force && !background && (quotaSummary != nil || quotaLoading) { return }
    if background && (quotaLoading || antigravityRefreshing) { return }
    guard codexSelectingAccountId == nil,
          claudeSelectingAccountId == nil,
          codexLoggingOutAccountId == nil,
          !antigravityRefreshing,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    let startedAtSeq = quotaSummarySeq
    tasks["quota"]?.cancel()
    tasks["codexRevalidate"]?.cancel()
    if !background {
      quotaLoading = true
      quotaError = nil
    }
    if force {
      codexSelectError = nil
      claudeSelectError = nil
    }
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchQuotaSummary(session: session, force: force)
        let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        if let reconciled = self.reconcileSummary(decoded, startedAtSeq: startedAtSeq) {
          self.quotaSummary = reconciled
          self.quotaCheckedAt = Date().timeIntervalSince1970 * 1000.0
        }
        self.quotaError = nil
        if !background { self.quotaLoading = false }
      } catch is CancellationError {
        if !background && self.isCurrent(identity, epoch: epoch) { self.quotaLoading = false }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        if !background {
          self.quotaError = Self.formatError(error)
          self.quotaLoading = false
        }
      }
    }
    tasks["quota"] = task
    await task.value
  }

  /// Unified refresh: runs `GET /api/v1/quota/summary?force=1` and `POST /api/v1/quota/antigravity/refresh`
  /// concurrently, using revision reconciliation so a late summary never overwrites fresher Antigravity data.
  func refreshAllQuota() async {
    guard !isQuotaBusy,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    let startedAtSeq = quotaSummarySeq
    tasks["quota"]?.cancel()
    tasks["antigravityRefresh"]?.cancel()
    tasks["codexRevalidate"]?.cancel()
    quotaLoading = true
    antigravityRefreshing = true
    quotaError = nil
    codexSelectError = nil
    claudeSelectError = nil

    let summaryTask = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchQuotaSummary(session: session, force: true)
        let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        if let reconciled = self.reconcileSummary(decoded, startedAtSeq: startedAtSeq) {
          self.quotaSummary = reconciled
          self.quotaCheckedAt = Date().timeIntervalSince1970 * 1000.0
        }
        self.quotaError = nil
        self.quotaLoading = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) { self.quotaLoading = false }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaError = Self.formatError(error)
        self.quotaLoading = false
      }
    }

    let agyTask = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.refreshAntigravityQuota(session: session)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        if (200..<300).contains(response.status),
           let parsed = try? SettingsConsoleExtrasCodec.decodeQuotaProvider(
             status: response.status,
             body: response.body,
             id: "antigravity"
           ) {
          let previous = self.quotaSummary?.providers.first(where: { $0.id == "antigravity" })
          let merged = SettingsQuotaRules.mergeAntigravity(previous: previous, incoming: parsed)
          self.recordAntigravityLatest(merged)
        } else if !(200..<300).contains(response.status) {
          let previous = self.quotaSummary?.providers.first(where: { $0.id == "antigravity" })
          let merged = SettingsQuotaRules.mergeAntigravity(previous: previous, incoming: nil)
          self.recordAntigravityLatest(merged)
        }
        self.antigravityRefreshing = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) { self.antigravityRefreshing = false }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        let previous = self.quotaSummary?.providers.first(where: { $0.id == "antigravity" })
        let merged = SettingsQuotaRules.mergeAntigravity(previous: previous, incoming: nil)
        self.recordAntigravityLatest(merged)
        self.antigravityRefreshing = false
      }
    }

    tasks["quota"] = summaryTask
    tasks["antigravityRefresh"] = agyTask
    await summaryTask.value
    await agyTask.value
  }

  private func recordAntigravityLatest(_ dto: SettingsQuotaProvider) {
    quotaSummarySeq &+= 1
    antigravityLatest = (seq: quotaSummarySeq, dto: dto)
    if let current = quotaSummary {
      quotaSummary = Self.replacingAntigravity(in: current, with: dto)
    }
  }

  private func reconcileSummary(
    _ incoming: SettingsQuotaSummary,
    startedAtSeq: UInt64
  ) -> SettingsQuotaSummary? {
    if startedAtSeq < quotaInvalidatedAt { return nil }
    var merged = incoming
    if let current = quotaSummary {
      if awaitingAccountBaseline.contains("codex") {
        if merged.codexAccountsMeta != nil { awaitingAccountBaseline.remove("codex") }
      } else if let prevCodex = current.codexAccountsMeta {
        let nextCodex = merged.codexAccountsMeta
        let regress = nextCodex == nil
          || (nextCodex!.revision < prevCodex.revision)
          || (nextCodex!.revision == prevCodex.revision && nextCodex!.snapshotSeq < prevCodex.snapshotSeq)
        if regress {
          let prevProvider = current.providers.first(where: { $0.id == "codex" })
          var providers = merged.providers
          if let prevProvider, let idx = providers.firstIndex(where: { $0.id == "codex" }) {
            providers[idx] = prevProvider
          }
          merged = SettingsQuotaSummary(
            providers: providers,
            codexSelectedId: prevCodex.selectedId,
            codexAccounts: prevCodex.rows,
            codexAccountsMeta: prevCodex,
            claudeAccounts: merged.claudeAccounts
          )
        }
      }
      if awaitingAccountBaseline.contains("claude") {
        if merged.claudeAccounts != nil { awaitingAccountBaseline.remove("claude") }
      } else if let prevClaude = current.claudeAccounts {
        let nextClaude = merged.claudeAccounts
        let regress = nextClaude == nil
          || (nextClaude!.revision < prevClaude.revision)
          || (nextClaude!.revision == prevClaude.revision && nextClaude!.snapshotSeq < prevClaude.snapshotSeq)
        if regress {
          let prevProvider = current.providers.first(where: { $0.id == "claude" })
          var providers = merged.providers
          if let prevProvider, let idx = providers.firstIndex(where: { $0.id == "claude" }) {
            providers[idx] = prevProvider
          }
          merged = SettingsQuotaSummary(
            providers: providers,
            codexSelectedId: merged.codexSelectedId,
            codexAccounts: merged.codexAccounts,
            codexAccountsMeta: merged.codexAccountsMeta,
            claudeAccounts: prevClaude
          )
        }
      }
    } else {
      if merged.codexAccountsMeta != nil { awaitingAccountBaseline.remove("codex") }
      if merged.claudeAccounts != nil { awaitingAccountBaseline.remove("claude") }
    }
    if let latest = antigravityLatest {
      if startedAtSeq < latest.seq {
        return Self.replacingAntigravity(in: merged, with: latest.dto)
      }
      let incomingAgy = merged.providers.first(where: { $0.id == "antigravity" })
      if incomingAgy == nil || (incomingAgy?.status == "not_connected" && incomingAgy?.fetchedAt == nil && latest.dto.fetchedAt != nil) {
        return Self.replacingAntigravity(in: merged, with: latest.dto)
      }
      antigravityLatest = nil
    }
    return merged
  }

  private static func replacingAntigravity(
    in summary: SettingsQuotaSummary,
    with dto: SettingsQuotaProvider
  ) -> SettingsQuotaSummary {
    var providers = summary.providers
    if let idx = providers.firstIndex(where: { $0.id == "antigravity" }) {
      providers[idx] = dto
    } else {
      providers.append(dto)
    }
    return SettingsQuotaSummary(
      providers: providers,
      codexSelectedId: summary.codexSelectedId,
      codexAccounts: summary.codexAccounts,
      codexAccountsMeta: summary.codexAccountsMeta,
      claudeAccounts: summary.claudeAccounts
    )
  }

  func refreshAntigravityQuota() async {
    guard !antigravityRefreshing,
          !quotaLoading,
          codexSelectingAccountId == nil,
          claudeSelectingAccountId == nil,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["codexRevalidate"]?.cancel()
    tasks["antigravityRefresh"]?.cancel()
    antigravityRefreshing = true
    quotaError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.refreshAntigravityQuota(session: session)
        guard (200..<300).contains(response.status) else {
          throw SettingsConsoleExtrasCodecError.httpStatus(response.status, message: nil)
        }
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        let summaryResponse = try await self.transport.fetchQuotaSummary(session: session, force: false)
        let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(
          status: summaryResponse.status,
          body: summaryResponse.body
        )
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaSummary = decoded
        self.quotaCheckedAt = Date().timeIntervalSince1970 * 1000.0
        self.antigravityRefreshing = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) { self.antigravityRefreshing = false }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaError = Self.formatError(error)
        self.antigravityRefreshing = false
      }
    }
    tasks["antigravityRefresh"] = task
    await task.value
  }

  func selectClaudeAccount(id: String) async {
    guard claudeSelectingAccountId == nil,
          !isQuotaBusy,
          let session = boundSession,
          session.canAccessDisplaySettings,
          let accounts = quotaSummary?.claudeAccounts,
          let target = accounts.rows.first(where: { $0.id == id }),
          target.id != accounts.selectedId,
          !SettingsQuotaRules.needsAccountLogin(provider: "claude", row: target) else {
      return
    }
    let epoch = sessionEpoch
    let identity = session.identity
    let startedAtSeq = quotaSummarySeq
    tasks["codexRevalidate"]?.cancel()
    tasks["claudeSelect"]?.cancel()
    claudeSelectingAccountId = id
    claudeSelectError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.selectClaudeAccount(session: session, accountId: id)
        let result = try SettingsConsoleExtrasCodec.decodeProviderAccountSelect(
          status: response.status,
          body: response.body,
          provider: "claude"
        )
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        if let reconciled = self.reconcileSummary(result.summary, startedAtSeq: startedAtSeq) {
          self.quotaSummary = reconciled
          self.quotaCheckedAt = Date().timeIntervalSince1970 * 1000.0
        }
        self.claudeSelectError = nil
        self.claudeSelectingAccountId = nil
        if result.revalidating {
          await self.revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
        }
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) && self.claudeSelectingAccountId == id {
          self.claudeSelectingAccountId = nil
        }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.claudeSelectError = Self.classifyCodexSelectError(error)
        self.claudeSelectingAccountId = nil
        await self.revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
      }
    }
    tasks["claudeSelect"] = task
    await task.value
  }

  @discardableResult
  func setClaudeUsageConnected(_ connected: Bool, accountId: String) async -> Bool {
    guard !claudeConnectBusy,
          !accountId.isEmpty,
          let session = boundSession,
          session.canAccessDisplaySettings else { return false }
    let epoch = sessionEpoch
    let identity = session.identity
    let startedAtSeq = quotaSummarySeq
    claudeConnectBusy = true
    claudeConnectError = nil
    do {
      let response = try await transport.connectQuota(
        session: session,
        provider: "claude",
        connected: connected,
        accountId: accountId
      )
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      if (200..<300).contains(response.status) {
        if let decoded = try? SettingsConsoleExtrasCodec.decodeQuotaSummary(status: response.status, body: response.body),
           let reconciled = reconcileSummary(decoded, startedAtSeq: startedAtSeq) {
          quotaSummary = reconciled
          quotaCheckedAt = Date().timeIntervalSince1970 * 1000.0
        } else {
          await revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
        }
        claudeConnectError = nil
        claudeConnectBusy = false
        return true
      }
      let code = (try? JSONSerialization.jsonObject(with: response.body) as? [String: Any])?["error"] as? String
      if response.status == 409 && code == "quota_migration_pending" {
        claudeConnectError = .migrationPending
      } else if response.status == 409 && code == "account_conflict" {
        claudeConnectError = .accountConflict
      } else {
        claudeConnectError = .failed
      }
      claudeConnectBusy = false
      await revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
      return false
    } catch is CancellationError {
      if isCurrent(identity, epoch: epoch) { claudeConnectBusy = false }
      return false
    } catch {
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      claudeConnectError = .failed
      claudeConnectBusy = false
      return false
    }
  }

  @discardableResult
  func saveAnthropicBudget(usd: String?) async -> Bool {
    guard let session = boundSession, session.canAccessDisplaySettings else { return false }
    let epoch = sessionEpoch
    let identity = session.identity
    let startedAtSeq = quotaSummarySeq
    do {
      let response = try await transport.saveAnthropicBudget(session: session, usd: usd)
      let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(status: response.status, body: response.body)
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      if let reconciled = reconcileSummary(decoded, startedAtSeq: startedAtSeq) {
        quotaSummary = reconciled
        quotaCheckedAt = Date().timeIntervalSince1970 * 1000.0
      }
      return true
    } catch {
      return false
    }
  }

  @discardableResult
  func logoutCodexAccount(id: String) async -> Bool {
    guard codexLoggingOutAccountId == nil,
          !isQuotaBusy,
          !id.isEmpty,
          let session = boundSession,
          session.canAccessDisplaySettings else { return false }
    let epoch = sessionEpoch
    let identity = session.identity
    let startedAtSeq = quotaSummarySeq
    codexLoggingOutAccountId = id
    codexSelectError = nil
    do {
      let response = try await transport.logoutCodexAccount(session: session, accountId: id)
      let result = try SettingsConsoleExtrasCodec.decodeProviderAccountSelect(
        status: response.status,
        body: response.body,
        provider: "codex"
      )
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      if let reconciled = reconcileSummary(result.summary, startedAtSeq: startedAtSeq) {
        quotaSummary = reconciled
        quotaCheckedAt = Date().timeIntervalSince1970 * 1000.0
      }
      codexLoggingOutAccountId = nil
      Task { [weak self] in await self?.loadAgentSettings(force: true) }
      if result.revalidating {
        await revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
      }
      return true
    } catch is CancellationError {
      if isCurrent(identity, epoch: epoch) && codexLoggingOutAccountId == id {
        codexLoggingOutAccountId = nil
      }
      return false
    } catch {
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      codexSelectError = Self.classifyCodexSelectError(error)
      codexLoggingOutAccountId = nil
      await revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
      return false
    }
  }

  func selectCodexAccount(id: String) async {
    guard codexSelectingAccountId == nil,
          !quotaLoading,
          !antigravityRefreshing,
          let session = boundSession,
          session.canAccessDisplaySettings,
          let summary = quotaSummary,
          let target = summary.codexAccounts.first(where: { $0.id == id }),
          target.id != summary.codexSelectedId,
          !target.needsLogin else {
      return
    }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["codexRevalidate"]?.cancel()
    tasks["codexSelect"]?.cancel()
    codexSelectingAccountId = id
    codexSelectError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.selectCodexAccount(session: session, accountId: id)
        let result = try SettingsConsoleExtrasCodec.decodeCodexAccountSelect(
          status: response.status,
          body: response.body
        )
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaSummary = result.summary
        self.codexSelectError = nil
        self.codexSelectingAccountId = nil
        if result.revalidating {
          await self.revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
        }
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) && self.codexSelectingAccountId == id {
          self.codexSelectingAccountId = nil
        }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.codexSelectError = Self.classifyCodexSelectError(error)
        self.codexSelectingAccountId = nil
        await self.revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
      }
    }
    tasks["codexSelect"] = task
    await task.value
  }

  private func revalidateQuotaSummary(
    session: SettingsBoundSession,
    identity: SettingsSessionIdentity,
    epoch: UInt64
  ) async {
    tasks["codexRevalidate"]?.cancel()
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchQuotaSummary(session: session, force: false)
        let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(
          status: response.status,
          body: response.body
        )
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaSummary = decoded
      } catch {
        // Keep the latest summary and any selection error if the follow-up read fails.
      }
    }
    tasks["codexRevalidate"] = task
    await task.value
  }

  private static func classifyCodexSelectError(_ error: Error) -> SettingsCodexAccountSelectError {
    if case .httpStatus(_, let code) = error as? SettingsConsoleExtrasCodecError,
       code == "account_conflict" || code == "account_not_found" {
      return .accountsChanged
    }
    return .failed
  }

  func loadModelRoster(force: Bool = false) async {
    if !force && (modelsLoaded || modelsLoading) { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["models"]?.cancel()
    modelsLoading = true
    modelsError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchModelRoster(session: session, target: "launch")
        let decoded = try SettingsConsoleExtrasCodec.decodeModelRoster(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.modelGroups = decoded
        self.modelsLoaded = true
        self.modelsError = nil
        self.modelsLoading = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.modelsError = Self.formatError(error)
        self.modelsLoading = false
      }
    }
    tasks["models"] = task
    await task.value
  }

  func loadAgentSettings(force: Bool = false) async {
    if !force && (agentSettings != nil || agentSettingsLoading) { return }
    guard !agentSettingsSaving,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    agentSettingsRequestToken &+= 1
    let token = agentSettingsRequestToken
    tasks["agentSettings"]?.cancel()
    agentSettingsLoading = true
    agentSettingsError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchAgentSettings(session: session)
        let decoded = try SettingsConsoleExtrasCodec.decodeAgentSettings(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        self.agentSettings = decoded
        self.agentSettingsError = nil
        self.agentSettingsLoading = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token {
          self.agentSettingsLoading = false
        }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        self.agentSettingsError = Self.formatError(error)
        self.agentSettingsLoading = false
        // Fall back to read-only launch roster when agent settings cannot be loaded.
        await self.loadModelRoster(force: false)
      }
    }
    tasks["agentSettings"] = task
    await task.value
  }

  func addModelToPool(_ model: SettingsModelCatalogModel) async {
    guard canWrite, let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.addModel(current.modelPool, model: model)
    await saveModelPool(next)
  }

  func removeModelFromPool(modelId: String) async {
    guard canWrite, !agentSettingsSaving, let current = agentSettings else { return }
    let previousPool = current.modelPool
    guard let removedIndex = previousPool.models.firstIndex(where: { $0.id == modelId }) else { return }
    let removedEntry = previousPool.models[removedIndex]
    let next = SettingsRoutingPoolRules.removeModel(
      previousPool,
      modelId: modelId,
      catalogProviders: current.catalogProviderByModelId
    )
    guard next != previousPool else { return }
    let remainingPriority = Set(next.providerPriority)
    let droppedPriority = previousPool.providerPriority.enumerated().first { !remainingPriority.contains($0.element) }
    let displayName = current.catalogModelMap[modelId]?.name ?? modelId
    // Optimistically apply removal and arm 5-second Undo banner; rolls back on save failure.
    let undo = SettingsModelPoolUndo(
      id: UUID(),
      modelId: modelId,
      modelName: displayName,
      entry: removedEntry,
      index: removedIndex,
      droppedPriorityIndex: droppedPriority?.offset,
      droppedPriorityProviderId: droppedPriority?.element
    )
    agentSettings = SettingsAgentSettings(
      modelPool: next,
      catalogProviders: current.catalogProviders,
      modelLogin: current.modelLogin,
      roleThresholds: current.roleThresholds,
      compactCeiling: current.compactCeiling
    )
    pendingPoolUndo = undo
    scheduleUndoDismiss(undo.id)

    let ok = await saveModelPool(next, rollbackTo: previousPool)
    if !ok && pendingPoolUndo?.id == undo.id {
      dismissPoolUndo()
    }
  }

  func undoRemoveModelFromPool() async {
    guard canWrite, let undo = pendingPoolUndo, let identity = boundSession?.identity else { return }
    let epoch = sessionEpoch
    dismissPoolUndo()
    // If the removal request is still in flight, wait for it instead of dropping Undo.
    if agentSettingsSaving, let inflight = tasks["agentSettings"] {
      await inflight.value
    }
    guard canWrite, isCurrent(identity, epoch: epoch), let live = agentSettings else { return }
    var models = live.modelPool.models
    if !models.contains(where: { $0.id == undo.entry.id }) {
      models.insert(undo.entry, at: min(undo.index, models.count))
    }
    var priority = live.modelPool.providerPriority
    if let droppedProvider = undo.droppedPriorityProviderId,
       let droppedIndex = undo.droppedPriorityIndex,
       !priority.contains(droppedProvider) {
      priority.insert(droppedProvider, at: min(droppedIndex, priority.count))
    }
    await saveModelPool(SettingsModelPoolState(models: models, providerPriority: priority))
  }

  func dismissPoolUndo() {
    tasks["poolUndoTimer"]?.cancel()
    tasks.removeValue(forKey: "poolUndoTimer")
    pendingPoolUndo = nil
  }

  private func scheduleUndoDismiss(_ undoId: UUID) {
    tasks["poolUndoTimer"]?.cancel()
    tasks["poolUndoTimer"] = Task<Void, Never> { [weak self] in
      try? await Task.sleep(nanoseconds: 5_000_000_000)
      guard !Task.isCancelled else { return }
      if self?.pendingPoolUndo?.id == undoId {
        self?.pendingPoolUndo = nil
      }
    }
  }

  func toggleModelEffort(modelId: String, level: String) async {
    guard canWrite,
          let current = agentSettings,
          let ladder = current.catalogModelMap[modelId]?.effortLevels else { return }
    let next = SettingsRoutingPoolRules.toggleEffort(
      current.modelPool,
      modelId: modelId,
      level: level,
      ladder: ladder
    )
    await saveModelPool(next)
  }

  func setModelSpeed(modelId: String, speed: SettingsModelSpeed) async {
    guard canWrite, let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.setSpeed(
      current.modelPool,
      modelId: modelId,
      speed: speed,
      model: current.catalogModelMap[modelId]
    )
    await saveModelPool(next)
  }

  func toggleProviderPriority(providerId: String) async {
    guard canWrite, let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.toggleProviderPriority(current.modelPool, providerId: providerId)
    await saveModelPool(next)
  }

  func moveModelInPool(modelId: String, direction: Int) async {
    guard canWrite, let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.moveModelWithinProvider(
      current.modelPool,
      modelId: modelId,
      direction: direction,
      catalogProviders: current.catalogProviderByModelId
    )
    await saveModelPool(next)
  }

  @discardableResult
  func saveModelPool(
    _ nextPool: SettingsModelPoolState,
    rollbackTo rollbackPool: SettingsModelPoolState? = nil
  ) async -> Bool {
    guard !agentSettingsSaving,
          let session = boundSession,
          session.canAccessDisplaySettings,
          let current = agentSettings else { return false }
    if rollbackPool == nil && nextPool == current.modelPool { return true }
    let epoch = sessionEpoch
    let identity = session.identity
    let body: Data
    do {
      body = try SettingsConsoleExtrasCodec.encodeModelPoolUpdate(nextPool, catalog: current.catalogModelMap)
    } catch {
      if let rollbackPool {
        agentSettings = SettingsAgentSettings(
          modelPool: rollbackPool,
          catalogProviders: current.catalogProviders,
          modelLogin: current.modelLogin,
          roleThresholds: current.roleThresholds,
          compactCeiling: current.compactCeiling
        )
      }
      agentSettingsError = Self.formatError(error)
      return false
    }
    agentSettingsRequestToken &+= 1
    let token = agentSettingsRequestToken
    tasks["agentSettings"]?.cancel()
    agentSettingsLoading = false
    agentSettingsSaving = true
    agentSettingsError = nil
    var succeeded = false
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.updateAgentSettings(session: session, body: body)
        let decoded = try SettingsConsoleExtrasCodec.decodeAgentSettings(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        self.agentSettings = decoded
        self.agentSettingsError = nil
        self.agentSettingsSaving = false
        succeeded = true
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token {
          self.agentSettingsSaving = false
        }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        if let rollbackPool, let live = self.agentSettings {
          self.agentSettings = SettingsAgentSettings(
            modelPool: rollbackPool,
            catalogProviders: live.catalogProviders,
            modelLogin: live.modelLogin,
            roleThresholds: live.roleThresholds,
            compactCeiling: live.compactCeiling
          )
        }
        self.agentSettingsError = Self.formatError(error)
        self.agentSettingsSaving = false
      }
    }
    tasks["agentSettings"] = task
    await task.value
    return succeeded
  }

  @discardableResult
  func saveCompactCeiling(_ ceiling: SettingsCompactCeiling) async -> Bool {
    guard !compactCeilingSaving,
          let session = boundSession,
          session.canAccessDisplaySettings,
          let current = agentSettings else { return false }
    if current.compactCeiling == ceiling { return true }
    let epoch = sessionEpoch
    let identity = session.identity
    let body: Data
    do {
      body = try SettingsConsoleExtrasCodec.encodeCompactCeilingUpdate(ceiling)
    } catch {
      compactCeilingError = Self.formatError(error)
      return false
    }
    compactCeilingSaving = true
    compactCeilingError = nil
    do {
      let response = try await transport.updateAgentSettings(session: session, body: body)
      let decoded = try SettingsConsoleExtrasCodec.decodeAgentSettings(status: response.status, body: response.body)
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      agentSettings = decoded
      compactCeilingSaving = false
      compactCeilingError = nil
      return true
    } catch is CancellationError {
      if isCurrent(identity, epoch: epoch) { compactCeilingSaving = false }
      return false
    } catch {
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      compactCeilingError = Self.formatError(error)
      compactCeilingSaving = false
      return false
    }
  }

  // MARK: - Model Auth (Anthropic API Key)

  func loadModelAuth(force: Bool = false) async {
    if !force && (modelAuthState != nil || modelAuthLoading) { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["modelAuth"]?.cancel()
    modelAuthLoading = true
    modelAuthError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchModelAuthState(session: session)
        let decoded = try SettingsConsoleExtrasCodec.decodeModelAuthState(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.modelAuthState = decoded
        self.modelAuthError = nil
        self.modelAuthLoading = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) { self.modelAuthLoading = false }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.modelAuthError = Self.formatError(error)
        self.modelAuthLoading = false
      }
    }
    tasks["modelAuth"] = task
    await task.value
  }

  /// Validates and saves the Anthropic API key via Console. Never persists, logs, or echoes the key.
  @discardableResult
  func signInAnthropic(apiKey: String) async -> Bool {
    let trimmed = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
          !modelAuthBusy,
          let session = boundSession,
          session.canAccessDisplaySettings else { return false }
    let epoch = sessionEpoch
    let identity = session.identity
    modelAuthBusy = true
    modelAuthError = nil
    do {
      let response = try await transport.putAnthropicApiKey(session: session, apiKey: trimmed)
      let decoded = try SettingsConsoleExtrasCodec.decodeModelAuthMutation(status: response.status, body: response.body)
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      modelAuthState = decoded
      modelAuthBusy = false
      modelAuthError = nil
      async let settingsRefresh: Void = loadAgentSettings(force: true)
      async let quotaRefresh: Void = loadQuotaSummary(force: true)
      _ = await (settingsRefresh, quotaRefresh)
      return true
    } catch is CancellationError {
      if isCurrent(identity, epoch: epoch) { modelAuthBusy = false }
      return false
    } catch {
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      modelAuthError = Self.sanitizeSecretError(Self.formatError(error), secret: trimmed)
      modelAuthBusy = false
      return false
    }
  }

  @discardableResult
  func signOutAnthropic() async -> Bool {
    guard !modelAuthBusy,
          let session = boundSession,
          session.canAccessDisplaySettings else { return false }
    let epoch = sessionEpoch
    let identity = session.identity
    modelAuthBusy = true
    modelAuthError = nil
    do {
      let response = try await transport.deleteAnthropicApiKey(session: session)
      let decoded = try SettingsConsoleExtrasCodec.decodeModelAuthMutation(status: response.status, body: response.body)
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      modelAuthState = decoded
      modelAuthBusy = false
      modelAuthError = nil
      async let settingsRefresh: Void = loadAgentSettings(force: true)
      async let quotaRefresh: Void = loadQuotaSummary(force: true)
      _ = await (settingsRefresh, quotaRefresh)
      return true
    } catch is CancellationError {
      if isCurrent(identity, epoch: epoch) { modelAuthBusy = false }
      return false
    } catch {
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch) else { return false }
      modelAuthError = Self.formatError(error)
      modelAuthBusy = false
      return false
    }
  }

  // MARK: - Provider OAuth (Claude & Codex; Antigravity is local-only)

  func oauthPhase(for provider: SettingsOAuthProvider) -> SettingsOAuthPhase {
    oauthPhases[provider] ?? .idle
  }

  func startOAuthLogin(provider: SettingsOAuthProvider, intent: SettingsOAuthIntent? = nil) async {
    let current = oauthPhase(for: provider)
    if case .starting = current { return }
    if case .pending = current { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    let gen = bumpOAuthGeneration(for: provider)
    tasks["oauthPoll:\(provider.rawValue)"]?.cancel()
    oauthPhases[provider] = .starting

    do {
      let response = try await transport.startOAuthLogin(session: session, provider: provider, intent: intent)
      let started = try SettingsConsoleExtrasCodec.decodeOAuthStart(status: response.status, body: response.body)
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch), oauthGeneration[provider] == gen else { return }
      let completeURL = SettingsOAuthRules.safeExternalURL(started.verificationUriComplete)
      let fallbackURL = SettingsOAuthRules.safeExternalURL(started.verificationUri)
      let externalURL = completeURL ?? fallbackURL
      let nowMs = Date().timeIntervalSince1970 * 1000.0
      guard let externalURL, started.expiresAt > nowMs else {
        oauthPhases[provider] = .failed(reason: .failed, intent: intent)
        return
      }
      oauthPhases[provider] = .pending(
        loginId: started.loginId,
        userCode: started.userCode,
        codeInUrl: completeURL != nil,
        pasteSupported: started.pasteSupported,
        url: externalURL,
        expiresAt: started.expiresAt,
        intent: intent
      )
      startOAuthPolling(provider: provider, loginId: started.loginId, expiresAt: started.expiresAt, intent: intent, session: session, identity: identity, epoch: epoch, gen: gen)
    } catch is CancellationError {
      return
    } catch {
      guard !Task.isCancelled, isCurrent(identity, epoch: epoch), oauthGeneration[provider] == gen else { return }
      oauthPhases[provider] = .failed(reason: .failed, intent: intent)
    }
  }

  func cancelOAuthLogin(provider: SettingsOAuthProvider) {
    let current = oauthPhase(for: provider)
    tasks["oauthPoll:\(provider.rawValue)"]?.cancel()
    tasks.removeValue(forKey: "oauthPoll:\(provider.rawValue)")
    _ = bumpOAuthGeneration(for: provider)
    oauthPhases[provider] = .idle
    guard case .pending(let loginId, _, _, _, _, _, _) = current,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    Task<Void, Never> { [transport] in
      _ = try? await transport.cancelOAuthLogin(session: session, provider: provider, loginId: loginId)
    }
  }

  func resetOAuthLogin(provider: SettingsOAuthProvider) {
    tasks["oauthPoll:\(provider.rawValue)"]?.cancel()
    tasks.removeValue(forKey: "oauthPoll:\(provider.rawValue)")
    _ = bumpOAuthGeneration(for: provider)
    oauthPhases[provider] = .idle
  }

  /// Submits pasted OAuth verification code for pending Claude login. Never stores, logs, or echoes the code.
  func submitClaudeLoginCode(_ code: String) async -> SettingsLoginCodeResult {
    let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
          let session = boundSession,
          session.canAccessDisplaySettings,
          case .pending(let loginId, _, _, let pasteSupported, _, _, _) = oauthPhase(for: .claude),
          pasteSupported else {
      return .failed
    }
    do {
      let response = try await transport.pasteClaudeLoginCode(session: session, loginId: loginId, code: trimmed)
      if (200..<300).contains(response.status) { return .accepted }
      if response.status == 400 { return .invalid }
      return .failed
    } catch {
      return .failed
    }
  }

  private func bumpOAuthGeneration(for provider: SettingsOAuthProvider) -> UInt64 {
    let next = (oauthGeneration[provider] ?? 0) &+ 1
    oauthGeneration[provider] = next
    return next
  }

  private func startOAuthPolling(
    provider: SettingsOAuthProvider,
    loginId: String,
    expiresAt: Double,
    intent: SettingsOAuthIntent?,
    session: SettingsBoundSession,
    identity: SettingsSessionIdentity,
    epoch: UInt64,
    gen: UInt64
  ) {
    tasks["oauthPoll:\(provider.rawValue)"]?.cancel()
    tasks["oauthPoll:\(provider.rawValue)"] = Task<Void, Never> { [weak self] in
      guard let self else { return }
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.oauthGeneration[provider] == gen else { return }
        var status: SettingsOAuthStatusResponse?
        var missing = false
        do {
          let response = try await self.transport.pollOAuthLoginStatus(session: session, provider: provider, loginId: loginId)
          if response.status == 404 {
            missing = true
          } else if (200..<300).contains(response.status) {
            status = try? SettingsConsoleExtrasCodec.decodeOAuthStatus(status: response.status, body: response.body)
          }
        } catch is CancellationError {
          return
        } catch {
          // Transient network failure retries on the next 2s tick.
        }
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.oauthGeneration[provider] == gen else { return }
        if missing {
          self.oauthPhases[provider] = .failed(reason: .failed, intent: intent)
          return
        }
        guard let status, status.state != "pending" else {
          if Date().timeIntervalSince1970 * 1000.0 >= expiresAt {
            self.oauthPhases[provider] = .failed(reason: .expired, intent: intent)
            return
          }
          continue
        }
        switch status.state {
        case "signed_in":
          self.oauthPhases[provider] = .idle
          async let q: Void = self.loadQuotaSummary(force: true)
          async let a: Void = self.loadAgentSettings(force: true)
          _ = await (q, a)
          return
        case "cancelled":
          self.oauthPhases[provider] = .idle
          return
        case "denied":
          self.oauthPhases[provider] = .failed(reason: .denied, intent: intent)
          return
        case "expired":
          self.oauthPhases[provider] = .failed(reason: .expired, intent: intent)
          return
        default:
          let reason: SettingsOAuthFailure
          switch status.code {
          case "duplicate_account": reason = .duplicateAccount
          case "account_mismatch": reason = .accountMismatch
          default: reason = .failed
          }
          self.oauthPhases[provider] = .failed(reason: reason, intent: intent)
          return
        }
      }
    }
  }

  // MARK: - CLI Runtimes (Read-Only)

  func loadCliRuntimes(refresh: Bool = false, force: Bool = false) async {
    if !refresh && !force && (cliRuntimes != nil || cliRuntimesLoading) { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["cliRuntimes"]?.cancel()
    cliRuntimesLoading = true
    cliRuntimesError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchCliRuntimes(session: session, refresh: refresh)
        let decoded = try SettingsConsoleExtrasCodec.decodeCliRuntimes(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.cliRuntimes = decoded
        self.cliRuntimesError = nil
        self.cliRuntimesLoading = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) { self.cliRuntimesLoading = false }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.cliRuntimesError = Self.formatError(error)
        self.cliRuntimesLoading = false
      }
    }
    tasks["cliRuntimes"] = task
    await task.value
  }

  private static func sanitizeSecretError(_ message: String, secret: String) -> String {
    guard !secret.isEmpty, message.contains(secret) else { return message }
    return "Authentication failed"
  }

  func loadReleaseNotes(locale: ResolvedSettingsLanguage, force: Bool = false) async {
    let targetLocale = (locale == .ko) ? "ko" : "en"
    if !force && releaseNotesLocale == targetLocale && !releaseNotes.isEmpty && !releaseNotesLoading { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["releaseNotes"]?.cancel()
    releaseNotesLoading = true
    releaseNotesError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response: SettingsHTTPResponse
        if force, let updates = self.updates {
          response = try await updates(.refreshNotes(locale))
        } else {
          response = try await self.transport.fetchReleaseNotes(session: session, locale: targetLocale)
        }
        let decoded = try SettingsConsoleExtrasCodec.decodeReleaseNotes(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.releaseNotes = decoded.notes
        self.releaseNotesStale = decoded.stale
        self.releaseNotesLocale = targetLocale
        self.releaseNotesError = nil
        self.releaseNotesLoading = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.releaseNotesError = Self.formatError(error)
        self.releaseNotesLoading = false
      }
    }
    tasks["releaseNotes"] = task
    await task.value
  }

  private func isCurrent(_ identity: SettingsSessionIdentity, epoch: UInt64) -> Bool {
    sessionEpoch == epoch && boundSession?.identity == identity && boundSession?.canAccessDisplaySettings == true
  }

  private static func formatError(_ error: Error) -> String {
    if let codecError = error as? SettingsConsoleExtrasCodecError {
      switch codecError {
      case .httpStatus(let status, let message):
        return (message?.isEmpty == false) ? message! : "HTTP \(status)"
      case .invalidJSON:
        return "Invalid JSON response"
      case .invalidPayload:
        return "Unexpected response format"
      }
    }
    return error.localizedDescription
  }
}
