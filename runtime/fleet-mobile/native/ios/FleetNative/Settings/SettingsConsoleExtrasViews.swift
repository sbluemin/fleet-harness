import SwiftUI

#if os(iOS)

private struct ExtrasScaledFont: ViewModifier {
  let baseSize: CGFloat
  let weight: Font.Weight
  let scale: SettingsFontScale
  @ScaledMetric private var dynamicBase: CGFloat

  init(baseSize: CGFloat, weight: Font.Weight = .regular, scale: SettingsFontScale) {
    self.baseSize = baseSize
    self.weight = weight
    self.scale = scale
    self._dynamicBase = ScaledMetric(wrappedValue: baseSize, relativeTo: .body)
  }

  func body(content: Content) -> some View {
    content.font(.system(size: scale.scaledSize(dynamicBase), weight: weight))
  }
}

private extension View {
  func extrasFont(_ baseSize: CGFloat, weight: Font.Weight = .regular, scale: SettingsFontScale) -> some View {
    modifier(ExtrasScaledFont(baseSize: baseSize, weight: weight, scale: scale))
  }
}

private struct ExtrasCardGroup<Content: View>: View {
  @ViewBuilder let content: () -> Content

  var body: some View {
    VStack(spacing: 0) {
      content()
    }
    .background(FleetPalette.panel)
    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .stroke(Color.primary.opacity(0.08), lineWidth: 1)
    )
  }
}

private var extrasDivider: some View {
  Rectangle()
    .fill(Color.primary.opacity(0.08))
    .frame(height: 1)
    .padding(.leading, 16)
}

// MARK: - Usage / Quota Detail View

struct SettingsUsageDetailView: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Spacer(minLength: 0)
        Button {
          Task { await extrasStore.loadQuotaSummary(force: true) }
        } label: {
          HStack(spacing: 6) {
            if extrasStore.quotaLoading {
              ProgressView()
                .controlSize(.small)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.system(size: 13, weight: .semibold))
            }
            Text(extrasStore.quotaLoading ? strings.usageRefreshing : strings.usageRefresh)
              .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 7)
          .background(FleetPalette.panel, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(extrasStore.isQuotaBusy)
      }

      if let error = extrasStore.quotaError?.trimmingCharacters(in: .whitespacesAndNewlines) {
        let message = error.isEmpty || isUsageCode(error) ? strings.usageUnavailable : error
        errorBanner(message: message, strings: strings) {
          Task { await extrasStore.loadQuotaSummary(force: true) }
        }
      }

      if let selectError = extrasStore.codexSelectError,
         !(extrasStore.quotaSummary?.providers.contains(where: { $0.id == "codex" }) ?? false) {
        codexSelectErrorBanner(selectError)
      }

      if let summary = extrasStore.quotaSummary {
        ForEach(summary.providers) { provider in
          providerSection(provider: provider, summary: summary)
        }
      } else if extrasStore.quotaLoading {
        statusCard(strings.usageLoading)
      } else if extrasStore.quotaError == nil {
        statusCard(strings.usageUnavailable)
      }
    }
    .task(id: extrasStore.sessionEpoch) {
      await extrasStore.loadQuotaSummary(force: false)
    }
  }

  @ViewBuilder
  private func providerSection(
    provider: SettingsQuotaProvider,
    summary: SettingsQuotaSummary
  ) -> some View {
    let isAntigravity = provider.id == "antigravity"
    let codexAccounts = (provider.id == "codex" && !summary.codexAccounts.isEmpty) ? summary.codexAccounts : []

    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text(strings.providerDisplayName(provider.id))
          .extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
        if let plan = provider.plan, !plan.isEmpty, codexAccounts.isEmpty {
          Text(plan)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Color.primary.opacity(0.06), in: Capsule())
        }
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 4)

      ExtrasCardGroup {
        if !codexAccounts.isEmpty {
          let allowSelection = codexAccounts.count > 1
          ForEach(Array(codexAccounts.enumerated()), id: \.element.id) { index, row in
            if index > 0 { extrasDivider }
            codexAccountRow(
              row,
              isSelected: row.id == summary.codexSelectedId,
              allowSelection: allowSelection
            )
          }
        } else {
          if let spend = provider.spend, provider.hasReadableWindows {
            spendRow(spend)
            if !provider.windows.isEmpty || provider.creditBalance != nil { extrasDivider }
          }

          if provider.hasReadableWindows {
            ForEach(Array(provider.windows.enumerated()), id: \.element.id) { index, window in
              if index > 0 { extrasDivider }
              windowMeterRow(window)
            }
          }

          if let balance = provider.creditBalance, provider.hasReadableWindows {
            if !provider.windows.isEmpty { extrasDivider }
            creditBalanceRow(balance)
          }

          if provider.hasReadableWindows && provider.status == "stale" {
            extrasDivider
            noteRow(strings.usageStale)
          } else if !provider.hasReadableWindows {
            noteRow(providerStatusMessage(provider))
          }

          if isAntigravity {
            extrasDivider
            Button {
              Task { await extrasStore.refreshAntigravityQuota() }
            } label: {
              HStack {
                Text(extrasStore.antigravityRefreshing ? strings.usageRefreshing : strings.usageAntigravityRefresh)
                  .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
                  .foregroundStyle(FleetPalette.settingsAccent)
                Spacer(minLength: 0)
                if extrasStore.antigravityRefreshing {
                  ProgressView().controlSize(.small)
                } else {
                  Image(systemName: "arrow.clockwise")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(FleetPalette.settingsAccent)
                }
              }
              .padding(.horizontal, 16)
              .padding(.vertical, 13)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(extrasStore.isQuotaBusy)
          }
        }
      }

      if provider.id == "codex", let selectError = extrasStore.codexSelectError {
        codexSelectErrorBanner(selectError)
      }
    }
  }

  private func codexSelectErrorBanner(_ error: SettingsCodexAccountSelectError) -> some View {
    Text(codexSelectErrorMessage(error))
      .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
      .foregroundStyle(FleetPalette.coral)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
  }

  private func codexSelectErrorMessage(_ error: SettingsCodexAccountSelectError) -> String {
    switch error {
    case .accountsChanged: return strings.usageCodexAccountsChanged
    case .failed: return strings.usageCodexSelectFailed
    }
  }

  private func codexAccountRow(
    _ row: SettingsCodexAccountRow,
    isSelected: Bool,
    allowSelection: Bool
  ) -> some View {
    let isSelectionBlocked = extrasStore.isQuotaBusy
    let isSelectingThis = extrasStore.codexSelectingAccountId == row.id
    let usesSelectionHeader = allowSelection && !row.needsLogin
    let canSelect = usesSelectionHeader && !isSelected

    return VStack(alignment: .leading, spacing: usesSelectionHeader ? 2 : 8) {
      HStack(spacing: 8) {
        Text(row.email ?? row.shortTag)
          .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.text)
        if let plan = row.quota.plan, !plan.isEmpty {
          Text(plan)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
        }
        Spacer(minLength: 0)
        if usesSelectionHeader {
          ZStack(alignment: .trailing) {
            codexSelectButtonLabel(isSelectingThis: false, isSelectionBlocked: false)
              .hidden()
              .accessibilityHidden(true)
            if isSelected {
              Text(strings.usageUsingBadge)
                .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.settingsAccent)
            } else if canSelect {
              Button {
                Task { await extrasStore.selectCodexAccount(id: row.id) }
              } label: {
                codexSelectButtonLabel(
                  isSelectingThis: isSelectingThis,
                  isSelectionBlocked: isSelectionBlocked
                )
              }
              .buttonStyle(.plain)
              .disabled(isSelectionBlocked)
              .opacity(isSelectionBlocked && !isSelectingThis ? 0.5 : 1)
              .accessibilityLabel("\(row.email ?? row.shortTag), \(strings.usageSelectAccount)")
            }
          }
          .layoutPriority(1)
        } else if isSelected {
          Text(strings.usageUsingBadge)
            .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.settingsAccent)
            .layoutPriority(1)
        }
      }
      if row.quota.hasReadableWindows {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(row.quota.windows) { window in
            windowMeterContent(window)
          }
        }
      } else {
        Text(providerStatusMessage(row.quota))
          .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, usesSelectionHeader ? 2 : 12)
    .padding(.bottom, 12)
  }

  private func codexSelectButtonLabel(
    isSelectingThis: Bool,
    isSelectionBlocked: Bool
  ) -> some View {
    Group {
      if isSelectingThis {
        ProgressView()
          .controlSize(.small)
      } else {
        Text(strings.usageSelectAccount)
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.settingsAccent)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(
      FleetPalette.settingsAccent.opacity(isSelectionBlocked ? 0.06 : 0.12),
      in: Capsule()
    )
    .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
    .contentShape(Rectangle())
  }

  private func windowMeterRow(_ window: SettingsQuotaWindow) -> some View {
    windowMeterContent(window)
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
  }

  private func windowMeterContent(_ window: SettingsQuotaWindow) -> some View {
    let label = ConsoleExtrasStore.windowTitle(window, strings: strings)
    let clamped = window.usedPercent.map { max(0.0, min(100.0, $0)) }
    let roundedPct = clamped.map { Int($0.rounded()) }
    let barColor = severityColor(window: window, clamped: clamped)
    let resetText: String? = window.resetsAt.flatMap { resetsAt in
      let remaining = resetsAt - Date().timeIntervalSince1970 * 1000.0
      return remaining > 0 ? strings.usageResetIn(strings.usageCountdownText(remainingMs: remaining)) : nil
    }

    return VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(label)
          .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.text)
        Spacer(minLength: 0)
        Text(roundedPct.map { strings.usageUsedPercent($0) } ?? "–")
          .extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(barColor)
      }
      if let resetText {
        Text(resetText)
          .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
      }
      if let clamped {
        GeometryReader { geo in
          ZStack(alignment: .leading) {
            Capsule()
              .fill(Color.primary.opacity(0.1))
            Capsule()
              .fill(barColor)
              .frame(width: max(0, geo.size.width * CGFloat(clamped / 100.0)))
          }
        }
        .frame(height: 6)
      }
    }
  }

  private func spendRow(_ spend: SettingsQuotaSpend) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(strings.usageSpendLine(spent: spend.spent, budget: spend.budget))
        .extrasFont(14, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.text)
      if let pct = spend.usedPercent {
        let clamped = max(0.0, min(100.0, pct))
        GeometryReader { geo in
          ZStack(alignment: .leading) {
            Capsule().fill(Color.primary.opacity(0.1))
            Capsule()
              .fill(pct >= 90 ? FleetPalette.coral : (pct >= 75 ? FleetPalette.warn : FleetPalette.settingsAccent))
              .frame(width: max(0, geo.size.width * CGFloat(clamped / 100.0)))
          }
        }
        .frame(height: 6)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  private func creditBalanceRow(_ balance: SettingsQuotaCreditBalance) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(balance.unlimited ? strings.usageUnlimitedCredits : strings.usageCreditBalance(balance.balance ?? "0"))
        .extrasFont(14, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.text)
      if balance.overageLimitReached {
        Text(strings.usageOverageReached)
          .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.warn)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  private func noteRow(_ text: String) -> some View {
    Text(text)
      .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
      .foregroundStyle(FleetPalette.secondary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
  }

  private func isUsageCode(_ message: String) -> Bool {
    message.range(of: #"^([a-z0-9_]+|HTTP [0-9]{3})$"#, options: .regularExpression) != nil
  }

  private func providerStatusMessage(_ provider: SettingsQuotaProvider) -> String {
    if provider.id == "antigravity" && provider.status == "not_connected" {
      return strings.usageAntigravityUnqueried
    }
    let message = provider.message?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let message, isUsageCode(message) { return strings.usageUnavailable }
    switch provider.status {
    case "signed_out", "not_connected": return strings.usageSignedOut
    case "expired": return strings.usageExpired
    case "no_subscription": return strings.usageNoSubscription
    case "unavailable": return strings.usageUnavailable
    default: return message ?? strings.usageUnavailable
    }
  }

  private func severityColor(window: SettingsQuotaWindow, clamped: Double?) -> Color {
    if window.pressure == "critical" { return FleetPalette.coral }
    if window.pressure == "elevated" { return FleetPalette.warn }
    if let clamped {
      if clamped >= 90 { return FleetPalette.coral }
      if clamped >= 75 { return FleetPalette.warn }
    }
    return FleetPalette.aurora
  }

  private func statusCard(_ text: String) -> some View {
    ExtrasCardGroup {
      Text(text)
        .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
    }
  }

  private func errorBanner(message: String, strings: SettingsStrings, onRetry: @escaping () -> Void) -> some View {
    HStack(spacing: 12) {
      Text(message)
        .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.coral)
      Spacer(minLength: 0)
      Button(strings.retry, action: onRetry)
        .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
    }
    .padding(12)
    .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
  }
}

// MARK: - Models Detail View

struct SettingsModelsDetailView: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  private struct PoolDisplayGroup: Identifiable {
    let id: String
    let entries: [SettingsModelPoolEntry]
    let waiting: Bool
  }

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  private var isBusy: Bool {
    extrasStore.agentSettingsLoading || extrasStore.agentSettingsSaving
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(spacing: 8) {
        if extrasStore.agentSettingsSaving {
          HStack(spacing: 6) {
            ProgressView().controlSize(.small)
            Text(strings.saving)
              .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
        Spacer(minLength: 0)
        Button {
          Task {
            async let settings: Void = extrasStore.loadAgentSettings(force: true)
            async let quota: Void = extrasStore.loadQuotaSummary(force: true)
            _ = await (settings, quota)
          }
        } label: {
          HStack(spacing: 6) {
            if extrasStore.agentSettingsLoading {
              ProgressView().controlSize(.small)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.system(size: 13, weight: .semibold))
            }
            Text(extrasStore.agentSettingsLoading ? strings.usageRefreshing : strings.usageRefresh)
              .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 7)
          .background(FleetPalette.panel, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
      }

      Text(strings.modelsPoolLede)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 4)

      if let error = extrasStore.agentSettingsError {
        HStack(spacing: 12) {
          Text(error)
            .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.coral)
          Spacer(minLength: 0)
          Button(strings.retry) {
            Task { await extrasStore.loadAgentSettings(force: true) }
          }
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          .disabled(isBusy)
        }
        .padding(12)
        .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      }

      if let settings = extrasStore.agentSettings {
        routingPoolContent(settings: settings)
      } else if extrasStore.agentSettingsLoading {
        ExtrasCardGroup {
          Text(strings.modelsLoading)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      } else if extrasStore.agentSettingsError == nil {
        ExtrasCardGroup {
          Text(strings.modelsUnavailable)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      }
    }
    .task(id: extrasStore.sessionEpoch) {
      async let settings: Void = extrasStore.loadAgentSettings(force: false)
      async let quota: Void = extrasStore.loadQuotaSummary(force: false)
      _ = await (settings, quota)
    }
  }

  @ViewBuilder
  private func routingPoolContent(settings: SettingsAgentSettings) -> some View {
    let catalogMap = settings.catalogModelMap
    let providerByModel = settings.catalogProviderByModelId
    let poolGroups = buildPoolGroups(settings: settings, providerByModel: providerByModel)
    let waitingGroups = poolGroups.filter(\.waiting)
    let waitingCount = waitingGroups.reduce(0) { $0 + $1.entries.count }
    let waitingProviderNames = waitingGroups.map { strings.providerDisplayName($0.id) }
    let poolProviderIds = Set(poolGroups.map(\.id))
    let activePriority = settings.modelPool.providerPriority.filter { poolProviderIds.contains($0) }
    let enabledIds = Set(settings.modelPool.models.map(\.id))

    if waitingCount > 0 {
      HStack(spacing: 8) {
        Image(systemName: "exclamationmark.triangle.fill")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(FleetPalette.warn)
        Text(strings.modelsPoolWaitingBanner(count: waitingCount, providers: waitingProviderNames))
          .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.text)
        Spacer(minLength: 0)
      }
      .padding(12)
      .background(FleetPalette.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // Section 1: Routing Pool
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(strings.modelsPoolHead)
          .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.text)
        Text(strings.modelsCountLabel(settings.modelPool.models.count))
          .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, 8)
          .padding(.vertical, 2)
          .background(Color.primary.opacity(0.06), in: Capsule())
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 4)

      if !activePriority.isEmpty {
        let priorityText = activePriority.enumerated()
          .map { "\($0.offset + 1) \(strings.providerDisplayName($0.element))" }
          .joined(separator: " · ")
        Text("\(strings.modelsPoolPin): \(priorityText)")
          .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, 4)
      }

      if poolGroups.isEmpty {
        ExtrasCardGroup {
          VStack(alignment: .leading, spacing: 4) {
            Text(strings.modelsPoolEmptyTitle)
              .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
            Text(strings.modelsPoolEmptyHint)
              .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16)
        }
      } else {
        ForEach(poolGroups) { group in
          poolProviderSection(
            group: group,
            priorityIndex: activePriority.firstIndex(of: group.id),
            catalogMap: catalogMap
          )
        }
        Text(strings.modelsPoolEffortHint)
          .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, 4)
      }
    }

    // Section 2: Add Models Catalog
    let visibleProviders = settings.catalogProviders.filter { provider in
      !provider.models.isEmpty && isProviderVisible(provider.id, login: settings.modelLogin)
    }

    VStack(alignment: .leading, spacing: 10) {
      Text(strings.modelsPoolAddHead)
        .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.text)
        .padding(.horizontal, 4)
        .padding(.top, 4)

      if visibleProviders.isEmpty {
        ExtrasCardGroup {
          Text(strings.modelsEmpty)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      } else {
        ForEach(visibleProviders) { provider in
          catalogProviderSection(provider: provider, enabledIds: enabledIds)
        }
      }
    }
  }

  private func poolProviderSection(
    group: PoolDisplayGroup,
    priorityIndex: Int?,
    catalogMap: [String: SettingsModelCatalogModel]
  ) -> some View {
    let isPinned = priorityIndex != nil
    let quotaBadge = providerQuotaBadge(providerId: group.id)

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Text(strings.providerDisplayName(group.id))
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
        if let quotaBadge {
          Text(quotaBadge.text)
            .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(quotaBadge.color)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(quotaBadge.color.opacity(0.12), in: Capsule())
        }
        Spacer(minLength: 0)
        Button {
          Task { await extrasStore.toggleProviderPriority(providerId: group.id) }
        } label: {
          HStack(spacing: 4) {
            if let priorityIndex {
              Text("\(priorityIndex + 1)")
                .extrasFont(11, weight: .bold, scale: appearanceStore.fontScale)
                .foregroundStyle(.white)
                .frame(minWidth: 16, minHeight: 16)
                .background(FleetPalette.settingsAccent, in: Circle())
            }
            Text(strings.modelsPoolPin)
              .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(isPinned ? FleetPalette.settingsAccent : .secondary)
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 5)
          .background(
            isPinned ? FleetPalette.settingsAccent.opacity(0.14) : Color.primary.opacity(0.06),
            in: Capsule()
          )
        }
        .buttonStyle(.plain)
        .disabled(extrasStore.agentSettingsSaving)
        .accessibilityLabel("\(strings.providerDisplayName(group.id)), \(strings.modelsPoolPin)")
        .accessibilityValue(priorityIndex.map { "\($0 + 1)" } ?? "")
      }
      .padding(.horizontal, 4)

      ExtrasCardGroup {
        ForEach(Array(group.entries.enumerated()), id: \.element.id) { index, entry in
          if index > 0 { extrasDivider }
          poolEntryRow(
            entry: entry,
            catalogModel: catalogMap[entry.id],
            waiting: group.waiting,
            canMoveUp: index > 0,
            canMoveDown: index < group.entries.count - 1
          )
        }
      }
    }
  }

  private func poolEntryRow(
    entry: SettingsModelPoolEntry,
    catalogModel: SettingsModelCatalogModel?,
    waiting: Bool,
    canMoveUp: Bool,
    canMoveDown: Bool
  ) -> some View {
    let displayName = catalogModel?.name ?? entry.id
    let ladder = catalogModel?.effortLevels ?? []
    let exposed = Set(entry.efforts ?? ladder)
    let supportedSpeeds = catalogModel?.supportedSpeeds ?? [.standard]

    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            Text(displayName)
              .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
            if let ctx = catalogModel?.contextWindow, ctx > 0 {
              Text(Self.formatContextWindow(ctx))
                .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.secondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Color.primary.opacity(0.06), in: Capsule())
            }
          }
          if waiting {
            Text(strings.modelsPoolStateWaiting)
              .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.warn)
          }
        }
        Spacer(minLength: 0)
        if canMoveUp || canMoveDown {
          HStack(spacing: 2) {
            Button {
              Task { await extrasStore.moveModelInPool(modelId: entry.id, direction: -1) }
            } label: {
              Image(systemName: "chevron.up")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(canMoveUp ? .primary : .tertiary)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canMoveUp || extrasStore.agentSettingsSaving)
            .accessibilityLabel("\(displayName) \(strings.modelsPoolMoveUp)")

            Button {
              Task { await extrasStore.moveModelInPool(modelId: entry.id, direction: 1) }
            } label: {
              Image(systemName: "chevron.down")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(canMoveDown ? .primary : .tertiary)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canMoveDown || extrasStore.agentSettingsSaving)
            .accessibilityLabel("\(displayName) \(strings.modelsPoolMoveDown)")
          }
        }
        Button {
          Task { await extrasStore.removeModelFromPool(modelId: entry.id) }
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(FleetPalette.secondary)
            .frame(width: 28, height: 28)
            .background(Color.primary.opacity(0.06), in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(extrasStore.agentSettingsSaving)
        .accessibilityLabel("\(displayName) \(strings.modelsPoolRemove)")
      }

      if !ladder.isEmpty {
        HStack(spacing: 8) {
          Text(strings.modelsPoolEffortsLabel)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(minWidth: 38, alignment: .leading)
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
              ForEach(ladder, id: \.self) { level in
                let isBase = SettingsRoutingPoolRules.baseEfforts.contains(level)
                let isOn = exposed.contains(level)
                if isBase {
                  Text(Self.effortChipLabel(level))
                    .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(Color.primary.opacity(0.07), in: Capsule())
                } else {
                  Button {
                    Task { await extrasStore.toggleModelEffort(modelId: entry.id, level: level) }
                  } label: {
                    Text(Self.effortChipLabel(level))
                      .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
                      .foregroundStyle(isOn ? FleetPalette.settingsAccent : .secondary)
                      .padding(.horizontal, 9)
                      .padding(.vertical, 5)
                      .background(
                        isOn ? FleetPalette.settingsAccent.opacity(0.16) : Color.primary.opacity(0.05),
                        in: Capsule()
                      )
                      .overlay(
                        Capsule()
                          .stroke(isOn ? FleetPalette.settingsAccent.opacity(0.45) : Color.primary.opacity(0.1), lineWidth: 1)
                      )
                  }
                  .buttonStyle(.plain)
                  .disabled(extrasStore.agentSettingsSaving)
                  .accessibilityLabel("\(displayName) \(level.uppercased())")
                  .accessibilityAddTraits(isOn ? .isSelected : [])
                }
              }
            }
          }
        }
      }

      if supportedSpeeds.count > 1 {
        HStack(spacing: 8) {
          Text(strings.modelsPoolSpeedLabel)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(minWidth: 38, alignment: .leading)
          HStack(spacing: 6) {
            ForEach(supportedSpeeds, id: \.self) { speed in
              let isSelected = entry.effectiveSpeed == speed
              Button {
                Task { await extrasStore.setModelSpeed(modelId: entry.id, speed: speed) }
              } label: {
                Text(strings.modelsSpeedLabel(speed))
                  .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
                  .foregroundStyle(isSelected ? FleetPalette.settingsAccent : .secondary)
                  .padding(.horizontal, 10)
                  .padding(.vertical, 5)
                  .background(
                    isSelected ? FleetPalette.settingsAccent.opacity(0.16) : Color.primary.opacity(0.05),
                    in: Capsule()
                  )
                  .overlay(
                    Capsule()
                      .stroke(isSelected ? FleetPalette.settingsAccent.opacity(0.45) : Color.primary.opacity(0.1), lineWidth: 1)
                  )
              }
              .buttonStyle(.plain)
              .disabled(extrasStore.agentSettingsSaving)
              .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
          }
          Spacer(minLength: 0)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  private func catalogProviderSection(
    provider: SettingsModelCatalogProvider,
    enabledIds: Set<String>
  ) -> some View {
    let quotaBadge = providerQuotaBadge(providerId: provider.id)

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Text(strings.providerDisplayName(provider.id))
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
        if let quotaBadge {
          Text(quotaBadge.text)
            .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(quotaBadge.color)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(quotaBadge.color.opacity(0.12), in: Capsule())
        }
        Spacer(minLength: 0)
        Text(strings.modelsCountLabel(provider.models.count))
          .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
      }
      .padding(.horizontal, 4)

      ExtrasCardGroup {
        ForEach(Array(provider.models.enumerated()), id: \.element.id) { index, model in
          if index > 0 { extrasDivider }
          let isInPool = enabledIds.contains(model.id)
          Button {
            Task {
              if isInPool {
                await extrasStore.removeModelFromPool(modelId: model.id)
              } else {
                await extrasStore.addModelToPool(model)
              }
            }
          } label: {
            HStack(spacing: 12) {
              VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                  Text(model.name)
                    .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.text)
                  if let ctx = model.contextWindow, ctx > 0 {
                    Text(Self.formatContextWindow(ctx))
                      .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
                      .foregroundStyle(FleetPalette.secondary)
                      .padding(.horizontal, 7)
                      .padding(.vertical, 2)
                      .background(Color.primary.opacity(0.06), in: Capsule())
                  }
                }
                if let desc = model.description, !desc.isEmpty {
                  Text(desc)
                    .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                }
              }
              Spacer(minLength: 0)
              Text(isInPool ? strings.modelsPoolAddedButton : strings.modelsPoolAddButton)
                .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
                .foregroundStyle(isInPool ? .secondary : FleetPalette.settingsAccent)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(
                  isInPool ? Color.primary.opacity(0.06) : FleetPalette.settingsAccent.opacity(0.14),
                  in: Capsule()
                )
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(extrasStore.agentSettingsSaving)
        }
      }
    }
  }

  private func buildPoolGroups(
    settings: SettingsAgentSettings,
    providerByModel: [String: String]
  ) -> [PoolDisplayGroup] {
    var order: [String] = []
    var grouped: [String: [SettingsModelPoolEntry]] = [:]
    for entry in settings.modelPool.models {
      guard let providerId = SettingsRoutingPoolRules.providerId(forModelId: entry.id, catalog: providerByModel) else {
        continue
      }
      if grouped[providerId] == nil {
        order.append(providerId)
        grouped[providerId] = []
      }
      grouped[providerId]?.append(entry)
    }
    let sortedProviders = order.enumerated()
      .sorted { lhs, rhs in
        let lRank = SettingsRoutingPoolRules.providerRank(lhs.element)
        let rRank = SettingsRoutingPoolRules.providerRank(rhs.element)
        if lRank != rRank { return lRank < rRank }
        return lhs.offset < rhs.offset
      }
      .map(\.element)

    return sortedProviders.compactMap { providerId in
      guard let entries = grouped[providerId], !entries.isEmpty else { return nil }
      let visible = isProviderVisible(providerId, login: settings.modelLogin)
      return PoolDisplayGroup(id: providerId, entries: entries, waiting: !visible)
    }
  }

  private func isProviderVisible(_ providerId: String, login: [String: String?]) -> Bool {
    let status = login[providerId] ?? nil
    return SettingsRoutingPoolRules.isProviderVisible(status: status, provider: providerId)
  }

  private func providerQuotaBadge(providerId: String) -> (text: String, color: Color)? {
    guard let provider = extrasStore.quotaSummary?.providers.first(where: { $0.id == providerId }),
          provider.hasReadableWindows else {
      return nil
    }
    if provider.windows.contains(where: { $0.pressure == "critical" || ($0.usedPercent ?? 0) >= 95 }) {
      return (strings.modelsPoolStateResting, FleetPalette.coral)
    }
    guard let maxUsed = provider.windows.compactMap(\.usedPercent).max() else { return nil }
    let rounded = Int(max(0, min(100, maxUsed)).rounded())
    let color: Color = rounded >= 90 ? FleetPalette.coral : (rounded >= 75 ? FleetPalette.warn : .secondary)
    return (strings.usageUsedPercent(rounded), color)
  }

  private static func effortChipLabel(_ level: String) -> String {
    switch level {
    case "low": return "LOW"
    case "medium": return "MEDIUM"
    case "high": return "HIGH"
    case "xhigh": return "XHIGH"
    case "max": return "MAX"
    default: return level.uppercased()
    }
  }

  private static func formatContextWindow(_ tokens: Int) -> String {
    tokens >= 1_000_000 ? "\(tokens / 1_000_000)M" : "\(Int((Double(tokens) / 1000.0).rounded()))K"
  }
}

// MARK: - Connectivity / Console Status Detail View

struct SettingsConnectivityDetailView: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      if let error = extrasStore.statusError {
        HStack(spacing: 12) {
          Text(error)
            .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.coral)
          Spacer(minLength: 0)
          Button(strings.retry) {
            Task { await extrasStore.loadConsoleStatus(force: true) }
          }
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
        }
        .padding(12)
        .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      }

      if let status = extrasStore.consoleStatus {
        ExtrasCardGroup {
          infoRow(label: strings.consoleNameLabel, value: status.name)
          extrasDivider
          infoRow(label: strings.consoleChannelLabel, value: status.channel)
          extrasDivider
          infoRow(label: strings.consoleWorkspacesLabel, value: "\(status.workspaces)")
          extrasDivider
          infoRow(
            label: strings.consolePortModeLabel,
            value: status.portMode == "static" ? strings.consolePortStatic : strings.consolePortDynamic
          )
          extrasDivider
          infoRow(label: strings.consoleEffectivePortLabel, value: "\(status.effectivePort)")
        }

        if !status.portHonored {
          Text(strings.consolePortFallbackNote)
            .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.warn)
            .padding(.horizontal, 6)
        }
      } else if extrasStore.statusLoading {
        ExtrasCardGroup {
          Text(strings.consoleStatusLoading)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      }
    }
    .task(id: extrasStore.sessionEpoch) {
      await extrasStore.loadConsoleStatus(force: false)
    }
  }

  private func infoRow(label: String, value: String) -> some View {
    HStack {
      Text(label)
        .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.text)
      Spacer(minLength: 0)
      Text(value)
        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 13)
  }
}

// MARK: - What's New / Release Notes Detail View

struct SettingsWhatsNewDetailView: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  private var resolvedLanguage: ResolvedSettingsLanguage {
    displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier)
  }

  private var strings: SettingsStrings {
    SettingsStrings(language: resolvedLanguage)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      if let error = extrasStore.releaseNotesError {
        HStack(spacing: 12) {
          Text(error)
            .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.coral)
          Spacer(minLength: 0)
          Button(strings.retry) {
            Task { await extrasStore.loadReleaseNotes(locale: resolvedLanguage, force: true) }
          }
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
        }
        .padding(12)
        .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      }

      if extrasStore.releaseNotesLoading && extrasStore.releaseNotes.isEmpty {
        ExtrasCardGroup {
          Text(strings.whatsNewLoading)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      } else if extrasStore.releaseNotes.isEmpty {
        ExtrasCardGroup {
          Text(strings.whatsNewEmpty)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      } else {
        ForEach(extrasStore.releaseNotes.prefix(10)) { note in
          ExtrasCardGroup {
            VStack(alignment: .leading, spacing: 10) {
              HStack {
                Text("v\(note.version)")
                  .extrasFont(16, weight: .semibold, scale: appearanceStore.fontScale)
                  .foregroundStyle(FleetPalette.text)
                Spacer(minLength: 0)
                if let date = note.date, !date.isEmpty {
                  Text(date)
                    .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.secondary)
                }
              }
              ForEach(note.sections) { section in
                VStack(alignment: .leading, spacing: 4) {
                  Text(strings.releaseNoteHeading(section.heading))
                    .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.secondary)
                  ForEach(Array(section.items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .top, spacing: 6) {
                      Text("•")
                        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
                        .foregroundStyle(FleetPalette.secondary)
                      Text(item)
                        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
                        .foregroundStyle(FleetPalette.text)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                  }
                }
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
          }
        }
      }
    }
    .task(id: "\(extrasStore.sessionEpoch)-\(resolvedLanguage.rawValue)") {
      await extrasStore.loadReleaseNotes(locale: resolvedLanguage, force: false)
    }
  }
}

// MARK: - Help Detail View

struct SettingsHelpDetailView: View {
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      ExtrasCardGroup {
        ForEach(Array(strings.helpTopics.enumerated()), id: \.offset) { index, topic in
          if index > 0 { extrasDivider }
          HStack(alignment: .top, spacing: 12) {
            Image(systemName: "questionmark.circle")
              .font(.system(size: 18, weight: .medium))
              .foregroundStyle(FleetPalette.secondary)
              .frame(width: 24, height: 24)
              .accessibilityHidden(true)
            Text(topic)
              .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 13)
        }
      }
      Text(strings.helpNote)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 6)
    }
  }
}

// MARK: - Version & Update Check Detail View

struct SettingsVersionDetailView: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      ExtrasCardGroup {
        versionRow(
          label: strings.consoleVersionLabel,
          value: extrasStore.consoleStatus.map { "v\($0.version)" } ?? "–"
        )
        if let channel = extrasStore.consoleStatus?.channel {
          extrasDivider
          versionRow(label: strings.consoleChannelLabel, value: channel)
        }
        if let appVersion = extrasStore.mobileAppVersion {
          extrasDivider
          versionRow(label: strings.mobileAppVersionLabel, value: "v\(appVersion)")
        }
      }

      ExtrasCardGroup {
        VStack(alignment: .leading, spacing: 12) {
          if let error = extrasStore.updateCheckError {
            Text(error)
              .extrasFont(14, weight: .medium, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.coral)
          } else if extrasStore.effectiveUpdateAvailable, let latest = extrasStore.effectiveLatestVersion {
            Text(strings.updateAvailableLabel(latest))
              .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.settingsAccent)
          } else if extrasStore.updateCheckResult != nil || extrasStore.consoleStatus != nil {
            Text(strings.upToDate)
              .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          }

          Button {
            Task { await extrasStore.checkForUpdates() }
          } label: {
            HStack(spacing: 8) {
              if extrasStore.updateChecking {
                ProgressView().controlSize(.small)
              }
              Text(extrasStore.updateChecking ? strings.checkingUpdate : strings.checkNow)
                .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 11)
            .background(FleetPalette.settingsAccent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .foregroundStyle(.white)
          }
          .buttonStyle(.plain)
          .disabled(extrasStore.updateChecking)
        }
        .padding(16)
      }
    }
    .task(id: extrasStore.sessionEpoch) {
      await extrasStore.loadConsoleStatus(force: false)
    }
  }

  private func versionRow(label: String, value: String) -> some View {
    HStack {
      Text(label)
        .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.text)
      Spacer(minLength: 0)
      Text(value)
        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 13)
  }
}

// MARK: - Experiments Detail View

struct SettingsExperimentsDetailView: View {
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  private var canToggleAdmiral: Bool {
    displayStore.canWrite(.admiralExperiment)
  }

  var body: some View {
    let capturedEpoch = displayStore.ownerEpoch
    VStack(alignment: .leading, spacing: 14) {
      ExtrasCardGroup {
        VStack(alignment: .leading, spacing: 10) {
          HStack(alignment: .center, spacing: 12) {
            ZStack {
              Circle()
                .fill(FleetPalette.warn.opacity(0.16))
                .frame(width: 36, height: 36)
              Image(systemName: "sparkle")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(FleetPalette.warn)
            }
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
              Text(strings.experimentsAdmiralTitle)
                .extrasFont(16, weight: .semibold, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.text)
              Text(displayStore.admiralEnabled ? strings.experimentsOn : strings.experimentsOff)
                .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
                .foregroundStyle(displayStore.admiralEnabled ? FleetPalette.positive : FleetPalette.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Toggle(
              "",
              isOn: Binding(
                get: { displayStore.admiralEnabled },
                set: { next in
                  Task { await displayStore.setAdmiralExperiment(next, expectedEpoch: capturedEpoch) }
                }
              )
            )
            .labelsHidden()
            .tint(FleetPalette.settingsAccent)
            .disabled(!canToggleAdmiral)
            .accessibilityLabel(strings.experimentsAdmiralTitle)
            .accessibilityIdentifier("settingsExperimentsAdmiralToggle")
          }

          Text(strings.experimentsAdmiralDetail)
            .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .fixedSize(horizontal: false, vertical: true)

          if let err = displayStore.fieldErrors[.admiralExperiment] {
            HStack(spacing: 8) {
              Text(err)
                .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.coral)
              Spacer(minLength: 0)
              Button(strings.retry) {
                Task { await displayStore.retry(.admiralExperiment, expectedEpoch: capturedEpoch) }
              }
              .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.settingsAccent)
            }
          }
        }
        .padding(16)
      }

      Text(strings.experimentsAdmiralFootnote)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 6)
        .fixedSize(horizontal: false, vertical: true)
    }
    .task(id: displayStore.ownerEpoch) {
      await displayStore.loadIfNeeded()
    }
  }
}

#endif
