import SwiftUI

#if os(iOS)

struct ExtrasScaledFont: ViewModifier {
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

extension View {
  func extrasFont(_ baseSize: CGFloat, weight: Font.Weight = .regular, scale: SettingsFontScale) -> some View {
    modifier(ExtrasScaledFont(baseSize: baseSize, weight: weight, scale: scale))
  }
}

struct ExtrasCardGroup<Content: View>: View {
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

var extrasDivider: some View {
  Rectangle()
    .fill(Color.primary.opacity(0.08))
    .frame(height: 1)
    .padding(.leading, 16)
}

// MARK: - Diagonal Hatched Projection Bar & Meter

private struct UsageMeterBar: View {
  let usedPercent: Double
  let barColor: Color
  let elapsedMark: Double?
  let projection: (left: Double, width: Double)?

  var body: some View {
    let clamped = max(0.0, min(100.0, usedPercent))
    GeometryReader { geo in
      let totalWidth = geo.size.width
      ZStack(alignment: .leading) {
        Capsule()
          .fill(Color.primary.opacity(0.1))

        if let projection, projection.width > 0 {
          let projX = totalWidth * CGFloat(projection.left / 100.0)
          let projW = max(0, totalWidth * CGFloat(projection.width / 100.0))
          Canvas { context, size in
            let step: CGFloat = 6
            var x: CGFloat = -size.height
            while x < size.width + size.height {
              var path = Path()
              path.move(to: CGPoint(x: x, y: size.height))
              path.addLine(to: CGPoint(x: x + size.height, y: 0))
              context.stroke(path, with: .color(barColor.opacity(0.45)), lineWidth: 1.5)
              x += step
            }
          }
          .frame(width: projW, height: geo.size.height)
          .clipShape(Capsule())
          .offset(x: projX)
        }

        Capsule()
          .fill(barColor)
          .frame(width: max(0, totalWidth * CGFloat(clamped / 100.0)))

        if let elapsedMark {
          let tickX = max(1, min(totalWidth - 1, totalWidth * CGFloat(elapsedMark / 100.0)))
          RoundedRectangle(cornerRadius: 1, style: .continuous)
            .fill(FleetPalette.text.opacity(0.75))
            .frame(width: 2, height: geo.size.height + 4)
            .offset(x: tickX - 1)
        }
      }
    }
    .frame(height: 7)
  }
}

// MARK: - Usage / Quota Detail View

struct SettingsUsageDetailView: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  @State private var nowMs: Double = Date().timeIntervalSince1970 * 1000.0
  @State private var showLegendSheet: Bool = false
  @State private var expandedAccounts: Set<String> = []
  @State private var editingAnthropicBudget: Bool = false
  @State private var budgetDraft: String = ""
  @State private var budgetError: BudgetFormError?
  @State private var budgetSaving: Bool = false

  private enum BudgetFormError {
    case invalid
    case failed
  }

  private var resolvedLanguage: ResolvedSettingsLanguage {
    displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier)
  }

  private var strings: SettingsStrings {
    SettingsStrings(language: resolvedLanguage)
  }

  private var localeIdForFormatting: String {
    resolvedLanguage == .ko ? "ko_KR" : "en_US"
  }

  private var lastUpdatedLabel: String? {
    let providers = extrasStore.quotaSummary?.providers ?? []
    let maxFetched = providers.compactMap(\.fetchedAt).max() ?? 0
    if maxFetched > 0 {
      let mins = max(0, Int(floor((nowMs - maxFetched) / 60_000.0)))
      return mins < 1 ? strings.usageUpdatedNow : strings.usageUpdatedMinutesAgo(mins)
    }
    if let checkedAt = extrasStore.quotaCheckedAt, checkedAt > 0 {
      let mins = max(0, Int(floor((nowMs - checkedAt) / 60_000.0)))
      return mins < 1 ? strings.usageCheckedNow : strings.usageUpdatedMinutesAgo(mins)
    }
    return nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      headerBar

      if extrasStore.isReadOnlySession {
        readOnlyBanner
      }

      if let error = extrasStore.quotaError?.trimmingCharacters(in: .whitespacesAndNewlines) {
        let message = error.isEmpty || isUsageCode(error) ? strings.usageUnavailable : error
        errorBanner(message: message, strings: strings) {
          Task { await extrasStore.refreshAllQuota() }
        }
      }

      if let selectError = extrasStore.codexSelectError,
         !(extrasStore.quotaSummary?.providers.contains(where: { $0.id == "codex" }) ?? false) {
        accountSelectErrorBanner(selectError)
      }

      if let summary = extrasStore.quotaSummary {
        ForEach(summary.providers) { rawProvider in
          let provider = SettingsQuotaRules.filteredProvider(rawProvider)
          providerSection(provider: provider, summary: summary)
        }
      } else if extrasStore.quotaLoading {
        statusCard(strings.usageLoading)
      } else if extrasStore.quotaError == nil {
        statusCard(strings.usageUnavailable)
      }
    }
    .sheet(isPresented: $showLegendSheet) {
      usageLegendSheet
        .fleetSettingsAppearance(appearanceStore)
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }
    .onAppear {
      extrasStore.setUsageScreenActive(true)
      nowMs = Date().timeIntervalSince1970 * 1000.0
    }
    .onDisappear {
      extrasStore.setUsageScreenActive(false)
    }
    .task(id: extrasStore.sessionEpoch) {
      await extrasStore.loadQuotaSummary(force: false)
      await withTaskGroup(of: Void.self) { group in
        group.addTask { @MainActor in
          while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 60_000_000_000)
            guard !Task.isCancelled else { break }
            await extrasStore.loadQuotaSummary(force: false, background: true)
            nowMs = Date().timeIntervalSince1970 * 1000.0
          }
        }
        group.addTask { @MainActor in
          while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 30_000_000_000)
            guard !Task.isCancelled else { break }
            nowMs = Date().timeIntervalSince1970 * 1000.0
          }
        }
      }
    }
  }

  private var headerBar: some View {
    HStack(spacing: 8) {
      if let updated = lastUpdatedLabel {
        Text(updated)
          .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.leading, 4)
      }
      Spacer(minLength: 0)
      Button {
        showLegendSheet = true
      } label: {
        Image(systemName: "questionmark.circle")
          .font(.system(size: 16, weight: .medium))
          .foregroundStyle(FleetPalette.secondary)
          .frame(width: 32, height: 32)
          .background(FleetPalette.panel, in: Circle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(strings.usageLegendAction)

      Button {
        Task {
          await extrasStore.refreshAllQuota()
          nowMs = Date().timeIntervalSince1970 * 1000.0
        }
      } label: {
        HStack(spacing: 6) {
          if extrasStore.quotaLoading || extrasStore.antigravityRefreshing {
            ProgressView()
              .controlSize(.small)
          } else {
            Image(systemName: "arrow.clockwise")
              .font(.system(size: 13, weight: .semibold))
          }
          Text((extrasStore.quotaLoading || extrasStore.antigravityRefreshing) ? strings.usageRefreshing : strings.usageRefresh)
            .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(FleetPalette.panel, in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(extrasStore.isQuotaBusy || !extrasStore.canWrite)
    }
  }

  private var readOnlyBanner: some View {
    HStack(spacing: 8) {
      Image(systemName: "lock.fill")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(FleetPalette.secondary)
      Text(strings.readOnlyHint)
        .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
      Spacer(minLength: 0)
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
  }

  private var usageLegendSheet: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          legendRow(
            swatch: Capsule().fill(FleetPalette.aurora).frame(width: 28, height: 7),
            text: strings.usageLegendFill
          )
          legendRow(
            swatch: ZStack {
              Capsule().fill(Color.primary.opacity(0.12)).frame(width: 28, height: 7)
              RoundedRectangle(cornerRadius: 1).fill(FleetPalette.text.opacity(0.8)).frame(width: 2, height: 11)
            },
            text: strings.usageLegendElapsed
          )
          legendRow(
            swatch: UsageMeterBar(
              usedPercent: 45,
              barColor: FleetPalette.warn,
              elapsedMark: nil,
              projection: (left: 45, width: 55)
            ).frame(width: 28, height: 7),
            text: strings.usageLegendProjection
          )

          Divider()

          Text(strings.usagePrivacyNote)
            .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(20)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.usageLegendAction)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.close) { showLegendSheet = false }
        }
      }
    }
  }

  private func legendRow<Swatch: View>(swatch: Swatch, text: String) -> some View {
    HStack(alignment: .top, spacing: 12) {
      swatch
        .padding(.top, 5)
      Text(text)
        .extrasFont(14, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
    }
  }

  @ViewBuilder
  private func providerSection(
    provider: SettingsQuotaProvider,
    summary: SettingsQuotaSummary
  ) -> some View {
    let multiAccounts = (provider.id == "claude" || provider.id == "codex") ? summary.accounts(for: provider.id) : nil
    let hasAccounts = (multiAccounts?.rows.isEmpty == false)
    let isAnthropicSpend = provider.id == "anthropic" && provider.spend != nil && (provider.status == "ok" || provider.status == "stale")

    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text(strings.providerDisplayName(provider.id))
          .extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
        if let plan = provider.plan, !plan.isEmpty, !hasAccounts {
          Text(plan)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Color.primary.opacity(0.06), in: Capsule())
        }
        Spacer(minLength: 0)
        if isAnthropicSpend && !editingAnthropicBudget && extrasStore.canWrite {
          Button {
            budgetDraft = provider.spend?.budget ?? ""
            budgetError = nil
            editingAnthropicBudget = true
          } label: {
            Text(strings.usageBudgetSet)
              .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.settingsAccent)
              .padding(.horizontal, 10)
              .padding(.vertical, 4)
              .background(FleetPalette.settingsAccent.opacity(0.12), in: Capsule())
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.horizontal, 4)

      ExtrasCardGroup {
        if let accounts = multiAccounts, !accounts.rows.isEmpty {
          multiAccountCardContent(providerId: provider.id, provider: provider, accounts: accounts)
        } else {
          singleProviderCardContent(provider: provider, isAnthropicSpend: isAnthropicSpend)
        }
      }

      if provider.id == "codex", let selectError = extrasStore.codexSelectError {
        accountSelectErrorBanner(selectError)
      }
      if provider.id == "claude", let selectError = extrasStore.claudeSelectError {
        accountSelectErrorBanner(selectError)
      }
      if provider.id == "claude", let connectError = extrasStore.claudeConnectError {
        claudeConnectErrorBanner(connectError)
      }
    }
  }

  @ViewBuilder
  private func multiAccountCardContent(
    providerId: String,
    provider: SettingsQuotaProvider,
    accounts: SettingsProviderAccounts
  ) -> some View {
    let selectedRow = accounts.rows.first(where: { $0.id == accounts.selectedId })
    let isExpanded = expandedAccounts.contains(providerId)
      || (selectedRow.map { SettingsQuotaRules.needsAccountLogin(provider: providerId, row: $0) } ?? false)
    let isClaude = providerId == "claude"

    // 1. Representative (selected) account header & meters shown first
    if let selected = selectedRow {
      let labels = SettingsQuotaRules.accountDisplayLabels(
        row: selected,
        rows: accounts.rows,
        fallbackTag: strings.usageAccountFallback
      )
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 8) {
          VStack(alignment: .leading, spacing: 2) {
            Text(labels.label)
              .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
            if !labels.detail.isEmpty {
              Text(labels.detail)
                .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
                .foregroundStyle(FleetPalette.secondary)
            }
          }
          Spacer(minLength: 0)
          Text(strings.usageUsingBadge)
            .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.settingsAccent)
        }

        if selected.quota.hasReadableWindows {
          ForEach(selected.quota.windows) { window in
            windowMeterContent(window)
          }
          creditsAndBalanceBlock(provider: selected.quota)
          if selected.quota.status == "stale" {
            Text(strings.usageStale)
              .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          }
        } else {
          Text(providerStatusMessage(selected.quota))
            .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
    } else {
      noteRow(strings.usageAccountsNone)
    }

    // 2. Claude usage collection consent toggle for the selected account
    if isClaude, let selectedId = accounts.selectedId {
      let currentStatus = selectedRow?.quota.status ?? provider.status
      let usageAllowed = currentStatus == "ok" || currentStatus == "stale" || currentStatus == "expired"
      extrasDivider
      HStack(spacing: 12) {
        Text(strings.usageClaudeConsentLabel)
          .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.text)
          .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
        if extrasStore.claudeConnectBusy {
          ProgressView().controlSize(.small)
        } else {
          Toggle(
            strings.usageClaudeConsentLabel,
            isOn: Binding(
              get: { usageAllowed },
              set: { next in
                Task { await extrasStore.setClaudeUsageConnected(next, accountId: selectedId) }
              }
            )
          )
          .labelsHidden()
          .tint(FleetPalette.settingsAccent)
          .disabled(!extrasStore.canWrite || extrasStore.isQuotaBusy || extrasStore.claudeConnectBusy)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 11)
    }

    // 3. Progressive disclosure for multi-account switching ("계정 N개 ∨")
    if accounts.rows.count > 1 || selectedRow == nil {
      let showList = isExpanded || selectedRow == nil
      extrasDivider
      Button {
        if expandedAccounts.contains(providerId) {
          expandedAccounts.remove(providerId)
        } else {
          expandedAccounts.insert(providerId)
        }
      } label: {
        HStack(spacing: 8) {
          Text(strings.usageAccountsCount(accounts.rows.count))
            .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
          Spacer(minLength: 0)
          Image(systemName: showList ? "chevron.up" : "chevron.down")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(FleetPalette.tertiary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      if showList {
        ForEach(accounts.rows) { row in
          extrasDivider
          accountSwitcherRow(
            providerId: providerId,
            row: row,
            rows: accounts.rows,
            isSelected: row.id == accounts.selectedId
          )
        }
      }
    }
  }

  private func accountSwitcherRow(
    providerId: String,
    row: SettingsCodexAccountRow,
    rows: [SettingsCodexAccountRow],
    isSelected: Bool
  ) -> some View {
    let labels = SettingsQuotaRules.accountDisplayLabels(
      row: row,
      rows: rows,
      fallbackTag: strings.usageAccountFallback
    )
    let needsLogin = SettingsQuotaRules.needsAccountLogin(provider: providerId, row: row)
    let isSelectingThis = (providerId == "claude" ? extrasStore.claudeSelectingAccountId : extrasStore.codexSelectingAccountId) == row.id
    let canSelect = !isSelected && !needsLogin && extrasStore.canWrite && !extrasStore.isQuotaBusy

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 2) {
          Text(labels.label)
            .extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.text)
          if !labels.detail.isEmpty {
            Text(labels.detail)
              .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
        Spacer(minLength: 0)
        if isSelected {
          Text(strings.usageUsingBadge)
            .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.settingsAccent)
        } else if !needsLogin {
          Button {
            Task {
              if providerId == "claude" {
                await extrasStore.selectClaudeAccount(id: row.id)
              } else {
                await extrasStore.selectCodexAccount(id: row.id)
              }
            }
          } label: {
            Group {
              if isSelectingThis {
                ProgressView().controlSize(.small)
              } else {
                Text(strings.usageSelectAccount)
                  .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
                  .foregroundStyle(FleetPalette.settingsAccent)
              }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(FleetPalette.settingsAccent.opacity(canSelect ? 0.12 : 0.06), in: Capsule())
          }
          .buttonStyle(.plain)
          .disabled(!canSelect)
          .accessibilityLabel("\(labels.fullName), \(strings.usageSelectAccount)")
        }
      }

      if !isSelected {
        if row.quota.hasReadableWindows {
          let previewText = row.quota.windows.prefix(2).compactMap { win -> String? in
            guard let pct = win.usedPercent else { return nil }
            let name = ConsoleExtrasStore.windowTitle(win, strings: strings)
            return "\(name) \(Int(max(0, min(100, pct)).rounded()))%"
          }.joined(separator: " · ")
          if !previewText.isEmpty {
            Text(previewText)
              .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          }
        } else {
          Text(providerStatusMessage(row.quota))
            .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }

  @ViewBuilder
  private func singleProviderCardContent(
    provider: SettingsQuotaProvider,
    isAnthropicSpend: Bool
  ) -> some View {
    if let spend = provider.spend, provider.hasReadableWindows {
      spendRow(spend, isAnthropic: isAnthropicSpend)
      if editingAnthropicBudget && isAnthropicSpend {
        extrasDivider
        anthropicBudgetForm(hasBudget: spend.budget != nil)
      }
      if let block = provider.block {
        extrasDivider
        providerBlockStrip(block)
      }
      if !provider.windows.isEmpty || provider.creditBalance != nil || (provider.credits?.available ?? 0) > 0 {
        extrasDivider
      }
    } else if let block = provider.block {
      providerBlockStrip(block)
      if provider.hasReadableWindows { extrasDivider }
    }

    if provider.hasReadableWindows {
      ForEach(Array(provider.windows.enumerated()), id: \.element.id) { index, window in
        if index > 0 { extrasDivider }
        windowMeterRow(window)
      }
      if provider.creditBalance != nil || (provider.credits?.available ?? 0) > 0 {
        if !provider.windows.isEmpty { extrasDivider }
        creditsAndBalanceBlock(provider: provider)
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
      }
    }

    if provider.hasReadableWindows && provider.status == "stale" {
      extrasDivider
      noteRow(strings.usageStale)
    } else if !provider.hasReadableWindows {
      noteRow(providerStatusMessage(provider))
    }
  }

  private func anthropicBudgetForm(hasBudget: Bool) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(strings.usageBudgetLabel)
        .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.text)

      TextField("20", text: $budgetDraft)
        .keyboardType(.decimalPad)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled(true)
        .extrasFont(15, weight: .regular, scale: appearanceStore.fontScale)
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .disabled(budgetSaving || !extrasStore.canWrite)
        .onChange(of: budgetDraft) { _, _ in
          budgetError = nil
        }

      if let budgetError {
        Text(budgetError == .invalid ? strings.usageBudgetInvalid : strings.usageBudgetFailed)
          .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.coral)
      } else {
        Text(strings.usageBudgetResetNote)
          .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
      }

      HStack(spacing: 8) {
        Button {
          submitAnthropicBudget()
        } label: {
          HStack(spacing: 6) {
            if budgetSaving { ProgressView().controlSize(.small) }
            Text(strings.usageBudgetSave)
              .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          }
          .foregroundStyle(.white)
          .padding(.horizontal, 14)
          .padding(.vertical, 8)
          .background(FleetPalette.settingsAccent, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(budgetSaving || !extrasStore.canWrite)

        Button {
          editingAnthropicBudget = false
          budgetError = nil
        } label: {
          Text(strings.usageBudgetCancel)
            .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Color.primary.opacity(0.06), in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(budgetSaving)

        Spacer(minLength: 0)

        if hasBudget {
          Button {
            clearAnthropicBudget()
          } label: {
            Text(strings.usageBudgetRemove)
              .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.coral)
              .padding(.horizontal, 10)
              .padding(.vertical, 8)
          }
          .buttonStyle(.plain)
          .disabled(budgetSaving || !extrasStore.canWrite)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  private func submitAnthropicBudget() {
    guard let parsed = SettingsQuotaRules.parseBudgetInput(budgetDraft) else {
      budgetError = .invalid
      return
    }
    budgetSaving = true
    budgetError = nil
    Task {
      let ok = await extrasStore.saveAnthropicBudget(usd: parsed)
      budgetSaving = false
      if ok {
        editingAnthropicBudget = false
      } else {
        budgetError = .failed
      }
    }
  }

  private func clearAnthropicBudget() {
    budgetSaving = true
    budgetError = nil
    Task {
      let ok = await extrasStore.saveAnthropicBudget(usd: nil)
      budgetSaving = false
      if ok {
        editingAnthropicBudget = false
        budgetDraft = ""
      } else {
        budgetError = .failed
      }
    }
  }

  private func providerBlockStrip(_ block: SettingsQuotaProviderBlock) -> some View {
    let text: String
    switch block.reason {
    case "balance_depleted": text = strings.usageBlockBalance
    case "spend_limit": text = strings.usageBlockSpendLimit
    default: text = strings.usageBlockRateLimit
    }
    return HStack(alignment: .top, spacing: 8) {
      Image(systemName: "exclamationmark.octagon.fill")
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(FleetPalette.coral)
        .padding(.top, 1)
      Text(text)
        .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.coral)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 11)
    .background(FleetPalette.coral.opacity(0.08))
  }

  private func accountSelectErrorBanner(_ error: SettingsCodexAccountSelectError) -> some View {
    Text(error == .accountsChanged ? strings.usageCodexAccountsChanged : strings.usageCodexSelectFailed)
      .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
      .foregroundStyle(FleetPalette.coral)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
  }

  private func claudeConnectErrorBanner(_ error: SettingsClaudeConnectError) -> some View {
    let text: String
    switch error {
    case .migrationPending: text = strings.usageClaudeMigrationPending
    case .accountConflict: text = strings.usageCodexAccountsChanged
    case .failed: text = strings.usageClaudeConsentFailed
    }
    return Text(text)
      .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
      .foregroundStyle(FleetPalette.coral)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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
    let barColor = colorForSeverity(SettingsQuotaRules.severity(for: window))
    let elapsedMark = SettingsQuotaRules.elapsedMarkPercent(for: window)
    let projection = SettingsQuotaRules.projectedSpan(for: window, nowMs: nowMs)
    let riskNote = SettingsQuotaRules.riskNote(for: window, nowMs: nowMs, strings: strings)
    let resetText: String? = window.resetsAt.flatMap { resetsAt in
      let remaining = resetsAt - nowMs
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
      if let clamped {
        UsageMeterBar(
          usedPercent: clamped,
          barColor: barColor,
          elapsedMark: elapsedMark,
          projection: projection
        )
      }
      if riskNote != nil || resetText != nil {
        HStack(spacing: 8) {
          if let riskNote {
            Text(riskNote)
              .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
              .foregroundStyle(barColor)
          }
          Spacer(minLength: 0)
          if let resetText {
            Text(resetText)
              .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
      }
    }
  }

  private func spendRow(_ spend: SettingsQuotaSpend, isAnthropic: Bool) -> some View {
    let formattedSpent = SettingsQuotaRules.formatUsd(spend.spent, localeIdentifier: localeIdForFormatting)
    let formattedBudget = spend.budget.map { SettingsQuotaRules.formatUsd($0, localeIdentifier: localeIdForFormatting) }
    let summaryText = formattedBudget.map { "\(formattedSpent) / \($0)" }
      ?? (resolvedLanguage == .ko ? "\(formattedSpent) 사용" : "\(formattedSpent) used")
    let remainingDelta: Double? = {
      guard let budgetStr = spend.budget,
            let budgetVal = Double(budgetStr),
            let spentVal = Double(spend.spent),
            budgetVal.isFinite, spentVal.isFinite else { return nil }
      return budgetVal - spentVal
    }()
    let barColor = colorForSeverity(SettingsQuotaRules.localPercentSeverity(spend.usedPercent))

    return VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(summaryText)
          .extrasFont(14, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.text)
        Spacer(minLength: 0)
        if let pct = spend.usedPercent, pct.isFinite {
          Text("\(Int(max(0, pct).rounded()))%")
            .extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(barColor)
        }
      }
      if let pct = spend.usedPercent, pct.isFinite {
        UsageMeterBar(
          usedPercent: pct,
          barColor: barColor,
          elapsedMark: nil,
          projection: nil
        )
      }
      if let remainingDelta {
        let formattedAbs = SettingsQuotaRules.formatUsd(String(abs(remainingDelta)), localeIdentifier: localeIdForFormatting)
        Text(remainingDelta < 0 ? strings.usageBudgetOver(formattedAbs) : strings.usageBudgetLeft(formattedAbs))
          .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(remainingDelta < 0 ? FleetPalette.coral : FleetPalette.secondary)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  @ViewBuilder
  private func creditsAndBalanceBlock(provider: SettingsQuotaProvider) -> some View {
    let visibleCredits = (provider.credits?.available ?? 0) > 0 ? provider.credits : nil
    let balance = provider.creditBalance
    if visibleCredits != nil || balance != nil {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 8) {
          if let balance {
            Text(balance.unlimited ? strings.usageUnlimitedCredits : strings.usageCreditBalance(balance.balance ?? "0"))
              .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
              .padding(.horizontal, 9)
              .padding(.vertical, 4)
              .background(Color.primary.opacity(0.07), in: Capsule())
          }
          if let credits = visibleCredits {
            Text(strings.usageResetCredits(credits.available))
              .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
              .padding(.horizontal, 9)
              .padding(.vertical, 4)
              .background(Color.primary.opacity(0.07), in: Capsule())
          }
          Spacer(minLength: 0)
        }
        if balance?.overageLimitReached == true {
          Text(strings.usageOverageReached)
            .extrasFont(12, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.warn)
        }
        if let expiry = visibleCredits?.nextExpiresAt, expiry > nowMs {
          Text(strings.usageResetCreditsExpiry(strings.usageCountdownText(remainingMs: expiry - nowMs)))
            .extrasFont(12, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
        }
      }
    }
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
      return strings.usageAntigravityAutoNote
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

  private func colorForSeverity(_ severity: SettingsQuotaSeverity) -> Color {
    switch severity {
    case .critical: return FleetPalette.coral
    case .warning: return FleetPalette.warn
    case .normal: return FleetPalette.aurora
    }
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

  private enum ActiveSubSheet: String, Identifiable {
    case catalog
    case providers
    case runtimes
    case compact

    var id: String { rawValue }
  }

  private struct PoolDisplayEntry: Identifiable {
    let entry: SettingsModelPoolEntry
    let resting: Bool
    var id: String { entry.id }
  }

  private struct PoolDisplayGroup: Identifiable {
    let id: String
    let entries: [PoolDisplayEntry]
    let waiting: Bool
  }

  @State private var activeSubSheet: ActiveSubSheet?

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  private var isBusy: Bool {
    extrasStore.agentSettingsLoading || extrasStore.agentSettingsSaving
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      headerBar

      if !extrasStore.canWrite {
        readOnlyBanner
      }

      Text(strings.modelsPoolLede)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 4)

      if let undo = extrasStore.pendingPoolUndo {
        ModelsUndoBannerView(
          undo: undo,
          fontScale: appearanceStore.fontScale,
          strings: strings,
          onUndo: { Task { await extrasStore.undoRemoveModelFromPool() } },
          onDismiss: { extrasStore.dismissPoolUndo() }
        )
      }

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
      } else if !extrasStore.modelGroups.isEmpty {
        rosterFallbackContent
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
    .sheet(item: $activeSubSheet) { sheet in
      Group {
        switch sheet {
        case .catalog:
          SettingsModelsCatalogSheet(
            extrasStore: extrasStore,
            appearanceStore: appearanceStore,
            displayStore: displayStore,
            deviceLocaleIdentifier: deviceLocaleIdentifier
          )
        case .providers:
          SettingsProviderConnectionsSheet(
            extrasStore: extrasStore,
            appearanceStore: appearanceStore,
            displayStore: displayStore,
            deviceLocaleIdentifier: deviceLocaleIdentifier
          )
        case .runtimes:
          SettingsCliRuntimesSheet(
            extrasStore: extrasStore,
            appearanceStore: appearanceStore,
            displayStore: displayStore,
            deviceLocaleIdentifier: deviceLocaleIdentifier
          )
        case .compact:
          SettingsCompactTimingSheet(
            extrasStore: extrasStore,
            appearanceStore: appearanceStore,
            displayStore: displayStore,
            deviceLocaleIdentifier: deviceLocaleIdentifier
          )
        }
      }
      .fleetSettingsAppearance(appearanceStore)
      .presentationDragIndicator(.visible)
    }
    .onAppear {
      extrasStore.setModelsScreenActive(true)
    }
    .onDisappear {
      extrasStore.setModelsScreenActive(false)
    }
    .task(id: extrasStore.sessionEpoch) {
      async let settings: Void = extrasStore.loadAgentSettings(force: false)
      async let quota: Void = extrasStore.loadQuotaSummary(force: false)
      async let roster: Void = extrasStore.loadModelRoster(force: false)
      async let auth: Void = extrasStore.loadModelAuth(force: false)
      _ = await (settings, quota, roster, auth)
    }
  }

  private var headerBar: some View {
    let summaryText: String? = {
      guard let settings = extrasStore.agentSettings else { return nil }
      let groups = buildPoolGroups(settings: settings, providerByModel: settings.catalogProviderByModelId)
      let poolCount = groups.reduce(0) { $0 + $1.entries.count }
      let usableCount = groups.reduce(0) { total, group in
        guard !group.waiting else { return total }
        return total + group.entries.filter { !$0.resting }.count
      }
      return strings.modelsHeaderSummary(pool: poolCount, usable: usableCount)
    }()

    return HStack(spacing: 8) {
      if extrasStore.agentSettingsSaving {
        HStack(spacing: 6) {
          ProgressView().controlSize(.small)
          Text(strings.saving)
            .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
        }
      } else if let summaryText {
        Text(summaryText)
          .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, 10)
          .padding(.vertical, 5)
          .background(FleetPalette.panel, in: Capsule())
      }
      Spacer(minLength: 0)
      Button {
        Task {
          async let settings: Void = extrasStore.loadAgentSettings(force: true)
          async let quota: Void = extrasStore.loadQuotaSummary(force: true)
          async let roster: Void = extrasStore.loadModelRoster(force: true)
          async let auth: Void = extrasStore.loadModelAuth(force: true)
          _ = await (settings, quota, roster, auth)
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
      .disabled(isBusy || !extrasStore.canWrite)
    }
  }

  private var readOnlyBanner: some View {
    HStack(spacing: 8) {
      Image(systemName: "lock.fill")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(FleetPalette.secondary)
      Text(strings.modelsReadOnlyBanner)
        .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
      Spacer(minLength: 0)
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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

    if waitingCount > 0 {
      Button {
        activeSubSheet = .providers
      } label: {
        HStack(spacing: 8) {
          Image(systemName: "exclamationmark.triangle.fill")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(FleetPalette.warn)
          Text(strings.modelsPoolWaitingBanner(count: waitingCount, providers: waitingProviderNames))
            .extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.text)
            .multilineTextAlignment(.leading)
          Spacer(minLength: 0)
          Image(systemName: "chevron.forward")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(FleetPalette.secondary)
        }
        .padding(12)
        .background(FleetPalette.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      }
      .buttonStyle(.plain)
    }

    // Section 1: Routing Pool (primary surface)
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .center, spacing: 8) {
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
        Button {
          activeSubSheet = .catalog
        } label: {
          Text(strings.modelsPoolAddButton)
            .extrasFont(12, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.settingsAccent)
            .padding(.horizontal, 11)
            .padding(.vertical, 5)
            .background(FleetPalette.settingsAccent.opacity(0.14), in: Capsule())
        }
        .buttonStyle(.plain)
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
          VStack(alignment: .leading, spacing: 8) {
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

    // Section 2: Progressive sub-screens (one decision per screen)
    subScreenNavigationCard(settings: settings)
  }

  private func subScreenNavigationCard(settings: SettingsAgentSettings) -> some View {
    let availableModelsCount = settings.catalogProviders
      .filter { isProviderVisible($0.id, login: settings.modelLogin) }
      .reduce(0) { $0 + $1.models.count }
    let connectedProvidersCount = settings.catalogProviders
      .filter { isProviderVisible($0.id, login: settings.modelLogin) }
      .count
    let totalProvidersCount = max(settings.catalogProviders.count, 4)
    let runtimesSummary: String? = extrasStore.cliRuntimes.map { snapshot in
      let installed = snapshot.runtimes.filter { $0.status != "missing" }.count
      return "\(installed)/\(snapshot.runtimes.count)"
    }

    return ExtrasCardGroup {
      subScreenRow(
        icon: "plus.circle",
        title: strings.modelsPoolAddHead,
        trailing: strings.modelsCountLabel(availableModelsCount)
      ) {
        activeSubSheet = .catalog
      }
      extrasDivider
      subScreenRow(
        icon: "key.fill",
        title: strings.modelsProvidersTitle,
        trailing: strings.modelsProvidersConnectedCount(connected: connectedProvidersCount, total: totalProvidersCount)
      ) {
        activeSubSheet = .providers
      }
      extrasDivider
      subScreenRow(
        icon: "terminal",
        title: strings.modelsRuntimesTitle,
        trailing: runtimesSummary
      ) {
        activeSubSheet = .runtimes
      }
      extrasDivider
      subScreenRow(
        icon: "slider.horizontal.3",
        title: strings.modelsCompactTitle,
        trailing: strings.modelsCompactSummaryLabel(settings.compactCeiling)
      ) {
        activeSubSheet = .compact
      }
    }
  }

  private func subScreenRow(
    icon: String,
    title: String,
    trailing: String?,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(systemName: icon)
          .font(.system(size: 16, weight: .medium))
          .foregroundStyle(FleetPalette.settingsAccent)
          .frame(width: 24, height: 24)
        Text(title)
          .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
          .foregroundStyle(FleetPalette.text)
        Spacer(minLength: 8)
        if let trailing {
          Text(trailing)
            .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
        }
        Image(systemName: "chevron.forward")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(FleetPalette.tertiary)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 13)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private var rosterFallbackContent: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(strings.modelsRosterFallbackNotice)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 4)

      ForEach(extrasStore.modelGroups) { group in
        VStack(alignment: .leading, spacing: 6) {
          Text(group.label)
            .extrasFont(13, weight: .semibold, scale: appearanceStore.fontScale)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 4)
          ExtrasCardGroup {
            ForEach(Array(group.rows.enumerated()), id: \.element.id) { index, row in
              if index > 0 { extrasDivider }
              HStack(spacing: 8) {
                Text(row.label)
                  .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
                  .foregroundStyle(FleetPalette.text)
                Spacer(minLength: 0)
                if let ctx = row.contextWindow, ctx > 0 {
                  Text(ModelsBadgeHelper.formatContextWindow(ctx))
                    .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
                    .foregroundStyle(FleetPalette.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06), in: Capsule())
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

  private func poolProviderSection(
    group: PoolDisplayGroup,
    priorityIndex: Int?,
    catalogMap: [String: SettingsModelCatalogModel]
  ) -> some View {
    let isPinned = priorityIndex != nil
    let quotaBadge = ModelsBadgeHelper.providerQuotaBadge(
      providerId: group.id,
      quotaSummary: extrasStore.quotaSummary,
      strings: strings
    )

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
        .disabled(!extrasStore.canWrite || extrasStore.agentSettingsSaving)
        .accessibilityLabel("\(strings.providerDisplayName(group.id)), \(strings.modelsPoolPin)")
        .accessibilityValue(priorityIndex.map { "\($0 + 1)" } ?? "")
      }
      .padding(.horizontal, 4)

      ExtrasCardGroup {
        ForEach(Array(group.entries.enumerated()), id: \.element.id) { index, item in
          if index > 0 { extrasDivider }
          poolEntryRow(
            entry: item.entry,
            catalogModel: catalogMap[item.entry.id],
            waiting: group.waiting,
            resting: item.resting,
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
    resting: Bool,
    canMoveUp: Bool,
    canMoveDown: Bool
  ) -> some View {
    let displayName = catalogModel?.name ?? entry.id
    let ladder = catalogModel?.effortLevels ?? []
    let exposed = Set(entry.efforts ?? ladder)
    let supportedSpeeds = catalogModel?.supportedSpeeds ?? [.standard]
    let writeDisabled = !extrasStore.canWrite || extrasStore.agentSettingsSaving

    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            Text(displayName)
              .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.text)
            if let ctx = catalogModel?.contextWindow, ctx > 0 {
              Text(ModelsBadgeHelper.formatContextWindow(ctx))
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
          } else if resting {
            Text(strings.modelsPoolStateResting)
              .extrasFont(11, weight: .semibold, scale: appearanceStore.fontScale)
              .foregroundStyle(FleetPalette.coral)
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
            .disabled(!canMoveUp || writeDisabled)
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
            .disabled(!canMoveDown || writeDisabled)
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
        .disabled(writeDisabled)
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
                  .disabled(writeDisabled)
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
              .disabled(writeDisabled)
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
      let providerQuota = extrasStore.quotaSummary?.providers.first(where: { $0.id == providerId })
      let displayEntries = entries.map { entry in
        let scopes = SettingsQuotaRules.quotaScopes(forModelId: entry.id, in: extrasStore.modelGroups)
        let resting = visible && SettingsQuotaRules.isModelResting(provider: providerQuota, quotaScopes: scopes)
        return PoolDisplayEntry(entry: entry, resting: resting)
      }
      return PoolDisplayGroup(id: providerId, entries: displayEntries, waiting: !visible)
    }
  }

  private func isProviderVisible(_ providerId: String, login: [String: String?]) -> Bool {
    let status = login[providerId] ?? nil
    return SettingsRoutingPoolRules.isProviderVisible(status: status, provider: providerId)
  }

  private static func effortChipLabel(_ level: String) -> String {
    switch level {
    case "low": return "LOW"
    case "medium": return "MEDIUM"
    case "high": return "HIGH"
    case "xhigh": return "XHIGH"
    case "max": return "MAX"
    case "persistent": return "PERSISTENT"
    default: return level.uppercased()
    }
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

  @State private var language: ResolvedSettingsLanguage?
  @State private var selection: String?
  @State private var tab: ReleaseTab = .overview

  private var locale: ResolvedSettingsLanguage { language ?? resolvedLanguage }
  private var notes: [SettingsReleaseNote] { extrasStore.releaseNotes }
  private var index: Int { notes.firstIndex { $0.id == selection } ?? 0 }
  private var page: Int { index / 10 }
  private var pages: Int { (notes.count + 9) / 10 }
  private var ko: Bool { strings.isKorean }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 10) {
        ForEach([ResolvedSettingsLanguage.en, .ko], id: \.self) { choice in
          chip(choice == .en ? "EN" : "한국어", selected: locale == choice) {
            if choice == locale { refresh() } else { language = choice }
          }
        }
        Spacer()
        if extrasStore.releaseNotesLoading { ProgressView().controlSize(.small) }
        Button(action: refresh) {
          Label(ko ? "새로고침" : "Refresh", systemImage: "arrow.clockwise")
            .labelStyle(.iconOnly).frame(width: 44, height: 44)
        }
        .disabled(extrasStore.releaseNotesLoading)
      }
      if extrasStore.releaseNotesError != nil {
        banner(strings.whatsNewLoadFailed, color: FleetPalette.coral)
      }
      if notes.isEmpty {
        if extrasStore.releaseNotesError == nil {
          Text(extrasStore.releaseNotesLoading ? strings.whatsNewLoading : strings.whatsNewEmpty)
            .foregroundStyle(FleetPalette.secondary)
        }
      } else {
        let note = notes[index]
        versionControls(note)
        productTabs(note)
        if extrasStore.releaseNotesStale {
          banner(ko ? "최신 소식이 아닐 수 있습니다." : "These release notes may be out of date.")
        }
        if extrasStore.releaseNotesLocale == "ko" && note.localizationFallback {
          banner(ko ? "영어로 표시하고 있습니다. 한국어를 선택하면 번역을 다시 시도합니다."
                    : "Showing English notes. Select 한국어 to retry the translation.")
        }
        if tab == .overview {
          overview(note)
        } else {
          sections(note)
        }
      }
    }
    .onChange(of: extrasStore.sessionEpoch) { _, _ in
      language = nil
      selection = nil
      tab = .overview
    }
    .task(id: "\(extrasStore.sessionEpoch)-\(locale.rawValue)") {
      guard !Task.isCancelled else { return }
      await extrasStore.loadReleaseNotes(locale: locale)
    }
    .onChange(of: extrasStore.releaseNotes) { _, notes in
      if let current = notes.first(where: { $0.id == selection }) ?? notes.first {
        if current.id != selection || !current.tabs.contains(tab) { tab = .overview }
        selection = current.id
      }
    }
  }

  private func refresh() {
    Task { await extrasStore.loadReleaseNotes(locale: locale, force: true) }
  }

  private func select(_ id: String) {
    selection = id
    tab = .overview
  }

  private func versionLabel(_ note: SettingsReleaseNote) -> String {
    note.version == "Unreleased" ? (ko ? "미출시" : "Unreleased") : "v\(note.version)"
  }

  private func versionControls(_ note: SettingsReleaseNote) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Menu {
        Picker(strings.versionTitle, selection: Binding(get: { note.id }, set: select)) {
          ForEach(notes.dropFirst(page * 10).prefix(10)) { option in
            Text(versionLabel(option) + (option.date.map { " · \($0)" } ?? "")).tag(option.id)
          }
        }
      } label: {
        HStack {
          Text(versionLabel(note)).fontWeight(.semibold)
          Image(systemName: "chevron.down").font(.caption)
          Spacer()
          if let date = note.date { Text(date).font(.footnote).foregroundStyle(.secondary) }
        }
        .frame(minHeight: 44)
      }
      if pages > 1 {
        HStack(spacing: 12) {
          Button { select(notes[(page - 1) * 10].id) } label: {
            Image(systemName: "chevron.left").frame(width: 44, height: 44)
          }
          .disabled(page == 0).accessibilityLabel(ko ? "더 새 버전" : "Newer versions")
          Text("\(page + 1) / \(pages)").monospacedDigit()
          Button { select(notes[(page + 1) * 10].id) } label: {
            Image(systemName: "chevron.right").frame(width: 44, height: 44)
          }
          .disabled(page + 1 >= pages).accessibilityLabel(ko ? "더 옛 버전" : "Older versions")
        }
        .frame(maxWidth: .infinity)
      }
    }
    .padding(.horizontal, 14)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14))
  }

  private func productTabs(_ note: SettingsReleaseNote) -> some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(note.tabs, id: \.self) { choice in
            chip(strings.releaseTab(choice), selected: choice == tab) { tab = choice }.id(choice)
          }
        }
      }
      .onChange(of: tab) { _, id in proxy.scrollTo(id, anchor: .center) }
    }
  }

  private func chip(_ text: String, selected: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(text).extrasFont(14, weight: .semibold, scale: appearanceStore.fontScale)
        .fixedSize().padding(.horizontal, 12).padding(.vertical, 8)
        .foregroundStyle(selected ? FleetPalette.settingsAccent : FleetPalette.secondary)
        .background(selected ? FleetPalette.settingsAccent.opacity(0.14) : FleetPalette.panel, in: Capsule())
        .frame(minHeight: 44)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func banner(_ text: String, color: Color = FleetPalette.warn) -> some View {
    Text(text).extrasFont(13, weight: .medium, scale: appearanceStore.fontScale)
      .foregroundStyle(color).frame(maxWidth: .infinity, alignment: .leading).padding(12)
      .background(color.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
  }

  private func overview(_ note: SettingsReleaseNote) -> some View {
    ForEach(note.tabs.dropFirst(), id: \.self) { product in
      let items = note.filteredSections(product).flatMap(\.items)
      if let first = items.first {
        Button { tab = product } label: {
          ExtrasCardGroup {
            VStack(alignment: .leading, spacing: 8) {
              HStack {
                Text(strings.releaseTab(product, summary: true))
                  .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
                Spacer()
                Text(ko ? "\(items.count)건" : "\(items.count) \(items.count == 1 ? "update" : "updates")")
                  .font(.caption).foregroundStyle(FleetPalette.secondary)
                Image(systemName: "chevron.right").font(.caption)
              }
              Text(verbatim: first.text)
                .extrasFont(14, scale: appearanceStore.fontScale)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(16)
          }
        }
        .buttonStyle(.plain)
      }
    }
  }

  private func sections(_ note: SettingsReleaseNote) -> some View {
    let content = SettingsStrings(language: extrasStore.releaseNotesLocale == "ko" && !note.localizationFallback ? .ko : .en)
    return ForEach(note.filteredSections(tab)) { section in
      ExtrasCardGroup {
        VStack(alignment: .leading, spacing: 10) {
          Text(content.releaseNoteHeading(section.heading))
            .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
          ForEach(Array(section.items.enumerated()), id: \.offset) { _, item in
            HStack(alignment: .top, spacing: 6) {
              Text("•").foregroundStyle(FleetPalette.secondary)
              Text(verbatim: item.text).fixedSize(horizontal: false, vertical: true)
            }
            .extrasFont(14, scale: appearanceStore.fontScale)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
      }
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
      ExtrasCardGroup {
        helpLink(strings.isKorean ? "GitHub 저장소" : "GitHub repository", path: "")
        extrasDivider
        helpLink(strings.isKorean ? "최신 릴리스" : "Latest release", path: "/releases/latest")
      }
      Text(strings.helpNote)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 6)
    }
  }

  private func helpLink(_ title: String, path: String) -> some View {
    Link(destination: URL(string: "https://github.com/sbluemin/fleet-harness" + path)!) {
      HStack {
        Text(title).extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
        Spacer()
        Image(systemName: "arrow.up.right.square")
      }
      .padding(16)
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

  @State private var confirmation: ConsoleUpdateOffer?

  @ViewBuilder
  private var updateDetail: some View {
    switch extrasStore.updateState {
    case .running(let step):
      Label(strings.updateDetail(step), systemImage: "arrow.triangle.2.circlepath")
    case .waiting:
      Label(strings.updateDetail("waiting"), systemImage: "wifi")
    case .completed(let version):
      Label(strings.isKorean ? "업데이트 완료 · v\(version)" : "Update verified · v\(version)", systemImage: "checkmark.circle")
        .foregroundStyle(FleetPalette.positive)
    case .failed(let reason):
      Text(strings.updateDetail(reason)).foregroundStyle(FleetPalette.coral)
    case .unconfirmed(let reason):
      Text(strings.updateDetail(reason)).foregroundStyle(FleetPalette.warn)
    case .idle:
      if let error = extrasStore.updateCheckError {
        Text(strings.updateDetail(error)).foregroundStyle(FleetPalette.coral)
      } else if extrasStore.statusError != nil {
        Text(strings.updateCheckFailed).foregroundStyle(FleetPalette.coral)
      } else if let block = extrasStore.updateBlock {
        Text(strings.updateDetail(block))
      } else if extrasStore.effectiveUpdateAvailable, let latest = extrasStore.effectiveLatestVersion {
        Text(strings.updateAvailableLabel(latest)).foregroundStyle(FleetPalette.settingsAccent)
      } else if extrasStore.consoleStatus != nil {
        Text(strings.upToDate)
      }
    }
  }

  private var buttonLabel: String {
    if extrasStore.updateChecking { return strings.checkingUpdate }
    if extrasStore.updateInFlight { return strings.isKorean ? "업데이트 중…" : "Updating…" }
    if extrasStore.updateOffer != nil { return strings.isKorean ? "업데이트" : "Update" }
    return strings.checkNow
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      ExtrasCardGroup {
        if !extrasStore.isReadOnlySession {
          versionRow(
            label: strings.consoleVersionLabel,
            value: extrasStore.consoleStatus.map { "v\($0.version)" } ?? "–"
          )
        }
        if let channel = extrasStore.consoleStatus?.channel {
          extrasDivider
          versionRow(label: strings.consoleChannelLabel, value: channel)
        }
        if let appVersion = extrasStore.mobileAppVersion {
          if !extrasStore.isReadOnlySession { extrasDivider }
          versionRow(label: strings.mobileAppVersionLabel, value: "v\(appVersion)")
        }
      }

      ExtrasCardGroup {
        VStack(alignment: .leading, spacing: 12) {
          updateDetail
            .extrasFont(15, weight: .medium, scale: appearanceStore.fontScale)
            .fixedSize(horizontal: false, vertical: true)

          Button {
            if let offer = extrasStore.updateOffer {
              confirmation = offer
            } else {
              Task { await extrasStore.checkForUpdates() }
            }
          } label: {
            HStack(spacing: 8) {
              if extrasStore.updateChecking || extrasStore.updateInFlight {
                ProgressView().controlSize(.small)
              }
              Text(buttonLabel)
                .extrasFont(15, weight: .semibold, scale: appearanceStore.fontScale)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 11)
            .background(FleetPalette.settingsAccent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .foregroundStyle(.white)
          }
          .buttonStyle(.plain)
          .disabled(extrasStore.updateChecking || extrasStore.statusLoading || extrasStore.updateInFlight
                    || extrasStore.updateBlock == "local_channel" || !extrasStore.canWrite)
        }
        .padding(16)
      }
    }
    .onChange(of: extrasStore.updateOffer) { _, next in
      if confirmation != next { confirmation = nil }
    }
    .alert(item: $confirmation) { offer in
      Alert(
        title: Text(strings.updateConfirmation(wsl: offer.policy.installation == "desktop-wsl")),
        message: Text("v\(offer.from) → v\(offer.target)"),
        primaryButton: .destructive(Text(strings.updateApply)) { extrasStore.applyUpdate(offer) },
        secondaryButton: .cancel(Text(strings.isKorean ? "취소" : "Cancel"))
      )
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
      Text(strings.experimentsIntro)
        .extrasFont(13, weight: .regular, scale: appearanceStore.fontScale)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 6)
        .fixedSize(horizontal: false, vertical: true)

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
    }
    .task(id: displayStore.ownerEpoch) {
      await displayStore.loadIfNeeded()
    }
  }
}

#endif
