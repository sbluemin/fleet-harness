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
    .background(Color(uiColor: .secondarySystemGroupedBackground))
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
          .background(Color(uiColor: .secondarySystemGroupedBackground), in: Capsule())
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
          .foregroundStyle(.secondary)
        if let plan = provider.plan, !plan.isEmpty, codexAccounts.isEmpty {
          Text(plan)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(.secondary)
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
                  .foregroundStyle(Color.accentColor)
                Spacer(minLength: 0)
                if extrasStore.antigravityRefreshing {
                  ProgressView().controlSize(.small)
                } else {
                  Image(systemName: "arrow.clockwise")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.accentColor)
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
      .foregroundStyle(.red)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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
          .foregroundStyle(.primary)
        if let plan = row.quota.plan, !plan.isEmpty {
          Text(plan)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(.secondary)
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
                .foregroundStyle(Color.accentColor)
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
            .foregroundStyle(Color.accentColor)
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
          .foregroundStyle(.secondary)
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
          .foregroundStyle(Color.accentColor)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(
      Color.accentColor.opacity(isSelectionBlocked ? 0.06 : 0.12),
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
          .foregroundStyle(.primary)
        Spacer(minLength: 0)
        Text(roundedPct.map { strings.usageUsedPercent($0) } ?? "–")
          .extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(barColor)
      }
      if let resetText {
        Text(resetText)
          .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
          .foregroundStyle(.secondary)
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
        .foregroundStyle(.primary)
      if let pct = spend.usedPercent {
        let clamped = max(0.0, min(100.0, pct))
        GeometryReader { geo in
          ZStack(alignment: .leading) {
            Capsule().fill(Color.primary.opacity(0.1))
            Capsule()
              .fill(pct >= 90 ? Color.red : (pct >= 75 ? Color.orange : Color.accentColor))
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
        .foregroundStyle(.primary)
      if balance.overageLimitReached {
        Text(strings.usageOverageReached)
          .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(.orange)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  private func noteRow(_ text: String) -> some View {
    Text(text)
      .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
      .foregroundStyle(.secondary)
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
    if window.pressure == "critical" { return .red }
    if window.pressure == "elevated" { return .orange }
    if let clamped {
      if clamped >= 90 { return .red }
      if clamped >= 75 { return .orange }
    }
    return .accentColor
  }

  private func statusCard(_ text: String) -> some View {
    ExtrasCardGroup {
      Text(text)
        .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
    }
  }

  private func errorBanner(message: String, strings: SettingsStrings, onRetry: @escaping () -> Void) -> some View {
    HStack(spacing: 12) {
      Text(message)
        .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(.red)
      Spacer(minLength: 0)
      Button(strings.retry, action: onRetry)
        .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
    }
    .padding(12)
    .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
  }
}

// MARK: - Models Detail View

struct SettingsModelsDetailView: View {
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
          Task { await extrasStore.loadModelRoster(force: true) }
        } label: {
          HStack(spacing: 6) {
            if extrasStore.modelsLoading {
              ProgressView().controlSize(.small)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.system(size: 13, weight: .semibold))
            }
            Text(extrasStore.modelsLoading ? strings.usageRefreshing : strings.usageRefresh)
              .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 7)
          .background(Color(uiColor: .secondarySystemGroupedBackground), in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(extrasStore.modelsLoading)
      }

      if let error = extrasStore.modelsError {
        HStack(spacing: 12) {
          Text(error)
            .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(.red)
          Spacer(minLength: 0)
          Button(strings.retry) {
            Task { await extrasStore.loadModelRoster(force: true) }
          }
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
        }
        .padding(12)
        .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      }

      if extrasStore.modelsLoading && !extrasStore.modelsLoaded {
        ExtrasCardGroup {
          Text(strings.modelsLoading)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      } else if extrasStore.modelGroups.isEmpty {
        ExtrasCardGroup {
          Text(strings.modelsEmpty)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      } else {
        ForEach(extrasStore.modelGroups) { group in
          VStack(alignment: .leading, spacing: 8) {
            HStack {
              Text(group.label)
                .extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
                .foregroundStyle(.secondary)
              Spacer(minLength: 0)
              Text(strings.modelsCountLabel(group.rows.count))
                .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
                .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 4)

            ExtrasCardGroup {
              ForEach(Array(group.rows.enumerated()), id: \.element.id) { index, row in
                if index > 0 { extrasDivider }
                VStack(alignment: .leading, spacing: 4) {
                  HStack(spacing: 8) {
                    Text(row.label)
                      .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
                      .foregroundStyle(.primary)
                    Spacer(minLength: 0)
                    if let ctx = row.contextWindow, ctx > 0 {
                      Text(Self.formatContextWindow(ctx))
                        .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                    }
                  }
                  if !row.efforts.isEmpty {
                    Text(row.efforts.joined(separator: " · "))
                      .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
                      .foregroundStyle(.secondary)
                  }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
              }
            }
          }
        }
      }
    }
    .task(id: extrasStore.sessionEpoch) {
      await extrasStore.loadModelRoster(force: false)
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
            .foregroundStyle(.red)
          Spacer(minLength: 0)
          Button(strings.retry) {
            Task { await extrasStore.loadConsoleStatus(force: true) }
          }
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
        }
        .padding(12)
        .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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
            .foregroundStyle(.orange)
            .padding(.horizontal, 6)
        }
      } else if extrasStore.statusLoading {
        ExtrasCardGroup {
          Text(strings.consoleStatusLoading)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(.secondary)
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
        .foregroundStyle(.primary)
      Spacer(minLength: 0)
      Text(value)
        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(.secondary)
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
            .foregroundStyle(.red)
          Spacer(minLength: 0)
          Button(strings.retry) {
            Task { await extrasStore.loadReleaseNotes(locale: resolvedLanguage, force: true) }
          }
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
        }
        .padding(12)
        .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      }

      if extrasStore.releaseNotesLoading && extrasStore.releaseNotes.isEmpty {
        ExtrasCardGroup {
          Text(strings.whatsNewLoading)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      } else if extrasStore.releaseNotes.isEmpty {
        ExtrasCardGroup {
          Text(strings.whatsNewEmpty)
            .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(.secondary)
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
                  .foregroundStyle(.primary)
                Spacer(minLength: 0)
                if let date = note.date, !date.isEmpty {
                  Text(date)
                    .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
                    .foregroundStyle(.secondary)
                }
              }
              ForEach(note.sections) { section in
                VStack(alignment: .leading, spacing: 4) {
                  Text(strings.releaseNoteHeading(section.heading))
                    .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
                    .foregroundStyle(.secondary)
                  ForEach(Array(section.items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .top, spacing: 6) {
                      Text("•")
                        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
                        .foregroundStyle(.secondary)
                      Text(item)
                        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
                        .foregroundStyle(.primary)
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
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .accessibilityHidden(true)
            Text(topic)
              .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(.primary)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 13)
        }
      }
      Text(strings.helpNote)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(.secondary)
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
              .foregroundStyle(.red)
          } else if extrasStore.effectiveUpdateAvailable, let latest = extrasStore.effectiveLatestVersion {
            Text(strings.updateAvailableLabel(latest))
              .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(Color.accentColor)
          } else if extrasStore.updateCheckResult != nil || extrasStore.consoleStatus != nil {
            Text(strings.upToDate)
              .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(.secondary)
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
            .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
        .foregroundStyle(.primary)
      Spacer(minLength: 0)
      Text(value)
        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(.secondary)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 13)
  }
}

#endif
