import SwiftUI
import UIKit

#if os(iOS)

// MARK: - Shared Helpers

enum ModelsBadgeHelper {
  static func providerQuotaBadge(
    providerId: String,
    quotaSummary: SettingsQuotaSummary?,
    strings: SettingsStrings
  ) -> (text: String, color: Color)? {
    guard let raw = quotaSummary?.providers.first(where: { $0.id == providerId }) else {
      return nil
    }
    let provider = SettingsQuotaRules.filteredProvider(raw)
    guard provider.hasReadableWindows else { return nil }
    let measured = provider.windows.compactMap { window -> (pct: Double, severity: SettingsQuotaSeverity)? in
      guard let pct = window.usedPercent else { return nil }
      return (pct, SettingsQuotaRules.severity(for: window))
    }
    guard let worst = measured.max(by: { lhs, rhs in
      let lRank = severityRank(lhs.severity)
      let rRank = severityRank(rhs.severity)
      if lRank != rRank { return lRank < rRank }
      return lhs.pct < rhs.pct
    }) else { return nil }
    let rounded = Int(max(0, min(100, worst.pct)).rounded())
    let color: Color
    switch worst.severity {
    case .critical: color = FleetPalette.coral
    case .warning: color = FleetPalette.warn
    case .normal: color = FleetPalette.secondary
    }
    return (strings.usageUsedPercent(rounded), color)
  }

  private static func severityRank(_ severity: SettingsQuotaSeverity) -> Int {
    switch severity {
    case .normal: return 0
    case .warning: return 1
    case .critical: return 2
    }
  }

  static func formatContextWindow(_ tokens: Int) -> String {
    tokens >= 1_000_000 ? "\(tokens / 1_000_000)M" : "\(Int((Double(tokens) / 1000.0).rounded()))K"
  }
}

struct ModelsUndoBannerView: View {
  let undo: SettingsModelPoolUndo
  let fontScale: SettingsFontScale
  let strings: SettingsStrings
  let onUndo: () -> Void
  let onDismiss: () -> Void

  var body: some View {
    HStack(spacing: 10) {
      Text(strings.modelsPoolRemovedToast(undo.modelName))
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(2)
      Spacer(minLength: 4)
      Button(strings.modelsPoolUndo, action: onUndo)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .buttonStyle(.plain)
      Button(action: onDismiss) {
        Image(systemName: "xmark")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(FleetPalette.secondary)
          .frame(width: 24, height: 24)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(strings.close)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
    .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous)
        .stroke(Color.primary.opacity(0.1), lineWidth: 1)
    )
  }
}

// MARK: - 1. Add Models Catalog Sheet

struct SettingsModelsCatalogSheet: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  @Environment(\.dismiss) private var dismiss
  @State private var searchQuery: String = ""
  @State private var selectedProvider: String? = nil

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if !extrasStore.canWrite {
            readOnlyBanner
          }

          if let undo = extrasStore.pendingPoolUndo {
            ModelsUndoBannerView(
              undo: undo,
              fontScale: appearanceStore.fontScale,
              strings: strings,
              onUndo: { Task { await extrasStore.undoRemoveModelFromPool() } },
              onDismiss: { extrasStore.dismissPoolUndo() }
            )
          }

          searchField

          if let settings = extrasStore.agentSettings {
            let visibleProviders = settings.catalogProviders.filter { provider in
              let status = settings.modelLogin[provider.id] ?? nil
              return !provider.models.isEmpty && SettingsRoutingPoolRules.isProviderVisible(status: status, provider: provider.id)
            }

            if visibleProviders.isEmpty {
              SettingsGroup {
                Text(strings.modelsEmpty)
                  .fleetText(.body)
                  .foregroundStyle(FleetPalette.secondary)
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .padding(16)
              }
            } else {
              providerFilterChips(providers: visibleProviders)

              let enabledIds = Set(settings.modelPool.models.map(\.id))
              let filteredProviders: [(provider: SettingsModelCatalogProvider, models: [SettingsModelCatalogModel])] = visibleProviders.compactMap { provider in
                if let selectedProvider, selectedProvider != provider.id { return nil }
                let providerLabel = strings.providerDisplayName(provider.id)
                let matching = provider.models.filter { model in
                  SettingsModelCatalogSearch.matches(
                    query: searchQuery,
                    providerId: provider.id,
                    providerName: providerLabel,
                    modelName: model.name,
                    modelId: model.id
                  )
                }
                return matching.isEmpty ? nil : (provider, matching)
              }

              if filteredProviders.isEmpty {
                SettingsGroup {
                  Text(strings.modelsSearchEmpty)
                    .fleetText(.body)
                    .foregroundStyle(FleetPalette.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
                }
              } else {
                ForEach(filteredProviders, id: \.provider.id) { section in
                  catalogSection(provider: section.provider, models: section.models, enabledIds: enabledIds)
                }
              }
            }
          }
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, FleetSpace.l)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.modelsPoolAddHead)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.close) { dismiss() }
        }
      }
    }
  }

  private var readOnlyBanner: some View {
    HStack(spacing: 8) {
      Image(systemName: "lock.fill")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(FleetPalette.secondary)
      Text(strings.modelsReadOnlyBanner)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
      Spacer(minLength: 0)
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }

  private var searchField: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .foregroundStyle(FleetPalette.secondary)
      TextField(strings.modelsSearchPlaceholder, text: $searchQuery)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled(true)
        .fleetText(.body)
      if !searchQuery.isEmpty {
        Button { searchQuery = "" } label: {
          Image(systemName: "xmark.circle.fill")
            .foregroundStyle(FleetPalette.secondary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.searchClear)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous)
        .stroke(FleetPalette.hairline, lineWidth: 1)
    )
  }

  private func providerFilterChips(providers: [SettingsModelCatalogProvider]) -> some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: FleetSpace.xs) {
        SettingsChip(title: strings.modelsFilterAll, isSelected: selectedProvider == nil) {
          selectedProvider = nil
        }
        ForEach(providers) { provider in
          SettingsChip(title: strings.providerDisplayName(provider.id), isSelected: selectedProvider == provider.id) {
            selectedProvider = (selectedProvider == provider.id) ? nil : provider.id
          }
        }
      }
    }
  }

  private func catalogSection(
    provider: SettingsModelCatalogProvider,
    models: [SettingsModelCatalogModel],
    enabledIds: Set<String>
  ) -> some View {
    let badge = ModelsBadgeHelper.providerQuotaBadge(
      providerId: provider.id,
      quotaSummary: extrasStore.quotaSummary,
      strings: strings
    )
    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Text(strings.providerDisplayName(provider.id))
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
        if let badge {
          Text(badge.text)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(badge.color)
        }
        Spacer(minLength: 0)
        Text(strings.modelsCountLabel(models.count))
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
      }
      .padding(.horizontal, 4)

      SettingsGroup {
        ForEach(Array(models.enumerated()), id: \.element.id) { index, model in
          if index > 0 { SettingsRowLine() }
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
              VStack(alignment: .leading, spacing: 2) {
                Text(model.name)
                  .fleetText(.body)
                  .foregroundStyle(FleetPalette.text)
                let context = model.contextWindow.flatMap { $0 > 0 ? ModelsBadgeHelper.formatContextWindow($0) : nil }
                let detail = [context, model.description].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !detail.isEmpty {
                  Text(detail)
                    .fleetText(.aux)
                    .foregroundStyle(FleetPalette.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                }
              }
              Spacer(minLength: 0)
              Image(systemName: isInPool ? "checkmark" : "plus")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(isInPool ? FleetPalette.secondary : FleetPalette.text)
                .frame(width: 24)
                .accessibilityLabel(isInPool ? strings.modelsPoolAddedButton : strings.modelsPoolAddButton)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(!extrasStore.canWrite || extrasStore.agentSettingsSaving)
        }
      }
    }
  }
}

// MARK: - 2. Provider Connections Sheet (Option B + Strict Secret Hygiene)

struct SettingsProviderConnectionsSheet: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  @Environment(\.dismiss) private var dismiss

  // Transient secret buffers — NEVER persisted, NEVER logged, cleared immediately on submit & onDisappear.
  @State private var anthropicApiKey: String = ""
  @State private var claudePasteCode: String = ""
  @State private var claudePasteBusy: Bool = false
  @State private var claudePasteError: SettingsLoginCodeResult?

  @State private var confirmAnthropicSignOut: Bool = false
  @State private var pendingCodexLogoutAccount: SettingsCodexAccountRow?
  @State private var nowMs: Double = Date().timeIntervalSince1970 * 1000.0

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  private var hasPendingOAuth: Bool {
    if case .pending = extrasStore.oauthPhase(for: .claude) { return true }
    if case .pending = extrasStore.oauthPhase(for: .codex) { return true }
    return false
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if !extrasStore.canWrite {
            HStack(spacing: 8) {
              Image(systemName: "lock.fill")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
              Text(strings.modelsReadOnlyBanner)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
              Spacer(minLength: 0)
            }
            .padding(12)
            .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }

          Text(strings.modelsProvidersNote)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 4)

          if let authError = extrasStore.modelAuthError {
            Text(authError)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.coral)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(12)
              .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }

          claudeProviderSection
          anthropicProviderSection
          codexProviderSection
          antigravityProviderSection
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, FleetSpace.l)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.modelsProvidersTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.close) { dismiss() }
        }
      }
      .alert(strings.modelsProvidersApiKeySignOutTitle, isPresented: $confirmAnthropicSignOut) {
        Button(strings.modelsProvidersLoginCancel, role: .cancel) {}
        Button(strings.modelsProvidersSignOut, role: .destructive) {
          Task { _ = await extrasStore.signOutAnthropic() }
        }
      } message: {
        Text(strings.modelsProvidersApiKeySignOutMessage)
      }
      .alert(
        strings.modelsProvidersCodexLogoutTitle,
        isPresented: Binding(
          get: { pendingCodexLogoutAccount != nil },
          set: { if !$0 { pendingCodexLogoutAccount = nil } }
        )
      ) {
        Button(strings.modelsProvidersLoginCancel, role: .cancel) {
          pendingCodexLogoutAccount = nil
        }
        Button(strings.modelsProvidersSignOut, role: .destructive) {
          if let account = pendingCodexLogoutAccount {
            pendingCodexLogoutAccount = nil
            Task { _ = await extrasStore.logoutCodexAccount(id: account.id) }
          }
        }
      } message: {
        Text(strings.modelsProvidersCodexLogoutMessage)
      }
    }
    .task(id: extrasStore.sessionEpoch) {
      async let auth: Void = extrasStore.loadModelAuth(force: false)
      async let quota: Void = extrasStore.loadQuotaSummary(force: false)
      _ = await (auth, quota)
    }
    .task(id: hasPendingOAuth) {
      guard hasPendingOAuth else { return }
      while !Task.isCancelled {
        nowMs = Date().timeIntervalSince1970 * 1000.0
        try? await Task.sleep(nanoseconds: 1_000_000_000)
      }
    }
    .onDisappear {
      // Mandatory security hygiene: wipe transient secret inputs immediately when leaving screen.
      anthropicApiKey = ""
      claudePasteCode = ""
      claudePasteError = nil
    }
  }

  // MARK: - Claude Code (OAuth + Usage Consent; Logout is local-only)

  private var claudeProviderSection: some View {
    let accounts = extrasStore.quotaSummary?.claudeAccounts
    let providerDto = extrasStore.quotaSummary?.providers.first(where: { $0.id == "claude" })
    let phase = extrasStore.oauthPhase(for: .claude)
    let isIdle = phase == .idle

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("Claude Code")
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 0)
        if extrasStore.canWrite && isIdle {
          let hasRows = (accounts?.rows.isEmpty == false)
          Button {
            Task {
              await extrasStore.startOAuthLogin(provider: .claude, intent: hasRows ? .add : .primary)
            }
          } label: {
            Text(hasRows ? "+ \(strings.modelsProvidersAddAccount)" : strings.modelsProvidersSignIn)
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .frame(minHeight: 44)
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.horizontal, 4)

      SettingsGroup {
        if phase != .idle {
          oauthProgressBlock(provider: .claude, phase: phase)
          if accounts?.rows.isEmpty == false { SettingsRowLine() }
        }

        if let accounts, !accounts.rows.isEmpty {
          ForEach(Array(accounts.rows.enumerated()), id: \.element.id) { index, row in
            if index > 0 { SettingsRowLine() }
            oauthAccountRow(provider: .claude, row: row, rows: accounts.rows, selectedId: accounts.selectedId, isOAuthBusy: !isIdle)
          }

          if let selectedId = accounts.selectedId {
            let selectedRow = accounts.rows.first(where: { $0.id == selectedId })
            let currentStatus = selectedRow?.quota.status ?? providerDto?.status
            let usageAllowed = currentStatus == "ok" || currentStatus == "stale" || currentStatus == "expired"
            SettingsRowLine()
            HStack(spacing: 12) {
              Text(strings.usageClaudeConsentLabel)
                .fleetText(.aux)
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
                .tint(FleetPalette.secondary)
                .disabled(!extrasStore.canWrite || extrasStore.isQuotaBusy || extrasStore.claudeConnectBusy || !isIdle)
              }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
          }

          SettingsRowLine()
          Text(strings.modelsProvidersClaudeLogoutLocalOnly)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        } else if isIdle {
          VStack(alignment: .leading, spacing: 6) {
            Text(providerStatusText(providerDto?.status))
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.text)
            Text(strings.modelsProvidersClaudeLogoutLocalOnly)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16)
        }
      }

      if let connectError = extrasStore.claudeConnectError {
        let msg: String = {
          switch connectError {
          case .migrationPending: return strings.usageClaudeMigrationPending
          case .accountConflict: return strings.usageCodexAccountsChanged
          case .failed: return strings.usageClaudeConsentFailed
          }
        }()
        Text(msg)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 4)
      }
    }
  }

  // MARK: - Anthropic (API Key — SecureField + Confirm Delete)

  private var anthropicProviderSection: some View {
    let authProvider = extrasStore.modelAuthState?.provider("anthropic")
    let signedIn = authProvider?.signedIn == true

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("Anthropic")
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 0)
        if extrasStore.modelAuthLoading {
          ProgressView().controlSize(.small)
        } else {
          Text(signedIn ? strings.modelsProvidersSignedIn : strings.modelsProvidersSignedOut)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(signedIn ? FleetPalette.secondary : FleetPalette.secondary)
        }
      }
      .padding(.horizontal, 4)

      SettingsGroup {
        VStack(alignment: .leading, spacing: 10) {
          if signedIn {
            HStack(spacing: 12) {
              Text(strings.modelsProvidersSignedIn)
                .fleetText(.body)
                .foregroundStyle(FleetPalette.text)
              Spacer(minLength: 0)
              if extrasStore.canWrite {
                Button {
                  confirmAnthropicSignOut = true
                } label: {
                  HStack(spacing: 6) {
                    if extrasStore.modelAuthBusy { ProgressView().controlSize(.small) }
                    Text(extrasStore.modelAuthBusy ? strings.modelsProvidersWorking : strings.modelsProvidersSignOut)
                      .fleetText(.aux, weight: .medium)
                      .foregroundStyle(FleetPalette.coral)
                  }
                  .frame(minHeight: 44)
                }
                .buttonStyle(.plain)
                .disabled(extrasStore.modelAuthBusy)
              }
            }
          } else if extrasStore.canWrite {
            SecureField(strings.modelsProvidersApiKeyPlaceholder, text: $anthropicApiKey)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled(true)
              .textContentType(.password)
              .fleetText(.body)
              .padding(.horizontal, 12)
              .padding(.vertical, 10)
              .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
              .disabled(extrasStore.modelAuthBusy)

            Text(strings.modelsProvidersApiKeyHint)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)

            Button {
              let submitted = anthropicApiKey.trimmingCharacters(in: .whitespacesAndNewlines)
              // Wipe local secret buffer immediately upon submission.
              anthropicApiKey = ""
              guard !submitted.isEmpty else { return }
              Task { _ = await extrasStore.signInAnthropic(apiKey: submitted) }
            } label: {
              SettingsPrimaryLabel(
                title: extrasStore.modelAuthBusy ? strings.modelsProvidersVerifying : strings.modelsProvidersSignIn,
                isBusy: extrasStore.modelAuthBusy, fills: true
              )
            }
            .buttonStyle(.plain)
            .disabled(extrasStore.modelAuthBusy || anthropicApiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          } else {
            Text(strings.modelsProvidersSignedOut)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
        .padding(16)
      }
    }
  }

  // MARK: - Codex (OAuth Multi-Account + Confirm Disconnect)

  private var codexProviderSection: some View {
    let accounts = extrasStore.quotaSummary?.accounts(for: "codex")
    let providerDto = extrasStore.quotaSummary?.providers.first(where: { $0.id == "codex" })
    let phase = extrasStore.oauthPhase(for: .codex)
    let isIdle = phase == .idle

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("Codex")
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 0)
        if extrasStore.canWrite && isIdle {
          let hasRows = (accounts?.rows.isEmpty == false)
          Button {
            Task {
              await extrasStore.startOAuthLogin(provider: .codex, intent: hasRows ? .add : .primary)
            }
          } label: {
            Text(hasRows ? "+ \(strings.modelsProvidersAddAccount)" : strings.modelsProvidersSignIn)
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .frame(minHeight: 44)
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.horizontal, 4)

      SettingsGroup {
        if phase != .idle {
          oauthProgressBlock(provider: .codex, phase: phase)
          if accounts?.rows.isEmpty == false { SettingsRowLine() }
        }

        if let accounts, !accounts.rows.isEmpty {
          ForEach(Array(accounts.rows.enumerated()), id: \.element.id) { index, row in
            if index > 0 { SettingsRowLine() }
            oauthAccountRow(provider: .codex, row: row, rows: accounts.rows, selectedId: accounts.selectedId, isOAuthBusy: !isIdle)
          }
        } else if isIdle {
          Text(providerStatusText(providerDto?.status))
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
      }

      if let selectError = extrasStore.codexSelectError {
        Text(selectError == .accountsChanged ? strings.usageCodexAccountsChanged : strings.usageCodexSelectFailed)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 4)
      }
    }
  }

  // MARK: - Antigravity (Status + Local-Only Notice)

  private var antigravityProviderSection: some View {
    let providerDto = extrasStore.quotaSummary?.providers.first(where: { $0.id == "antigravity" })
    let loginStatus = extrasStore.agentSettings?.modelLogin["antigravity"] ?? nil
    let effectiveStatus = providerDto?.status ?? loginStatus

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("Antigravity")
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 0)
        Text(providerStatusText(effectiveStatus))
          .fleetText(.aux, weight: .medium)
          .foregroundStyle((effectiveStatus == "ok" || effectiveStatus == "stale") ? FleetPalette.secondary : FleetPalette.secondary)
      }
      .padding(.horizontal, 4)

      SettingsGroup {
        Text(strings.modelsProvidersLocalOnly)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16)
      }
    }
  }

  // MARK: - Shared OAuth UI Components

  private func oauthAccountRow(
    provider: SettingsOAuthProvider,
    row: SettingsCodexAccountRow,
    rows: [SettingsCodexAccountRow],
    selectedId: String?,
    isOAuthBusy: Bool
  ) -> some View {
    let labels = SettingsQuotaRules.accountDisplayLabels(
      row: row,
      rows: rows,
      fallbackTag: strings.usageAccountFallback
    )
    let isSelected = row.id == selectedId
    let needsLogin = SettingsQuotaRules.needsAccountLogin(provider: provider.rawValue, row: row)
    let isSelecting = (provider == .claude ? extrasStore.claudeSelectingAccountId : extrasStore.codexSelectingAccountId) == row.id
    let isLoggingOut = provider == .codex && extrasStore.codexLoggingOutAccountId == row.id
    let disabled = !extrasStore.canWrite || extrasStore.isQuotaBusy || isOAuthBusy

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 2) {
          Text(labels.label)
            .fleetText(.body, weight: .medium)
            .foregroundStyle(FleetPalette.text)
          if !labels.detail.isEmpty {
            Text(labels.detail)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
        Spacer(minLength: 0)
        if isSelected {
          Text(strings.usageUsingBadge)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.text)
        } else if !needsLogin && extrasStore.canWrite {
          Button {
            Task {
              if provider == .claude {
                await extrasStore.selectClaudeAccount(id: row.id)
              } else {
                await extrasStore.selectCodexAccount(id: row.id)
              }
            }
          } label: {
            Group {
              if isSelecting {
                ProgressView().controlSize(.small)
              } else {
                Text(strings.usageSelectAccount)
                  .fleetText(.aux, weight: .medium)
                  .foregroundStyle(FleetPalette.text)
              }
            }
            .frame(minHeight: 44)
          }
          .buttonStyle(.plain)
          .disabled(disabled)
        }
      }

      if extrasStore.canWrite && (needsLogin || provider == .codex) {
        HStack(spacing: 10) {
          if needsLogin {
            Button {
              Task { await extrasStore.startOAuthLogin(provider: provider, intent: .reauth(id: row.id)) }
            } label: {
              Text(strings.modelsProvidersSignInAgain)
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.text)
            }
            .buttonStyle(.plain)
            .disabled(disabled)
          }
          if provider == .codex {
            Button {
              pendingCodexLogoutAccount = row
            } label: {
              HStack(spacing: 4) {
                if isLoggingOut { ProgressView().controlSize(.small) }
                Text(strings.modelsProvidersSignOut)
                  .fleetText(.aux, weight: .medium)
                  .foregroundStyle(FleetPalette.coral)
              }
            }
            .buttonStyle(.plain)
            .disabled(disabled)
          }
          Spacer(minLength: 0)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  @ViewBuilder
  private func oauthProgressBlock(provider: SettingsOAuthProvider, phase: SettingsOAuthPhase) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      switch phase {
      case .idle:
        EmptyView()

      case .starting:
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text(strings.modelsProvidersLoginStarting)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }

      case .pending(_, let userCode, let codeInUrl, let pasteSupported, let url, let expiresAt, _):
        let instruction: String = {
          if userCode.isEmpty { return strings.modelsProvidersLoginPendingApprove }
          return codeInUrl ? strings.modelsProvidersLoginPendingConfirm : strings.modelsProvidersLoginPendingEnter
        }()
        Text(instruction)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.text)
          .fixedSize(horizontal: false, vertical: true)

        if !userCode.isEmpty {
          HStack(spacing: 8) {
            Text(strings.modelsProvidersLoginCodeLabel)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
            Text(userCode)
              .font(.system(.headline, design: .monospaced))
              .foregroundStyle(FleetPalette.text)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
        }

        let remainingMs = max(0, expiresAt - nowMs)
        Text(strings.modelsProvidersLoginWait(strings.usageCountdownText(remainingMs: remainingMs)))
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)

        HStack(spacing: 10) {
          if let url, SettingsOAuthRules.safeExternalURL(url.absoluteString) != nil {
            Button {
              // Strictly open validated https:// URL in the system browser (never a WebView).
              UIApplication.shared.open(url, options: [:], completionHandler: nil)
            } label: {
              SettingsPrimaryLabel(title: strings.modelsProvidersLoginOpenPage)
            }
            .buttonStyle(.plain)
          }

          Button {
            extrasStore.cancelOAuthLogin(provider: provider)
            if provider == .claude {
              claudePasteCode = ""
              claudePasteError = nil
            }
          } label: {
            Text(strings.modelsProvidersLoginCancel)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
          .buttonStyle(.plain)
        }

        if provider == .claude && pasteSupported && extrasStore.canWrite {
          Divider()
          VStack(alignment: .leading, spacing: 8) {
            Text(strings.modelsProvidersLoginPasteHint)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)

            HStack(spacing: 8) {
              SecureField(strings.modelsProvidersLoginPastePlaceholder, text: $claudePasteCode)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled(true)
                .textContentType(.oneTimeCode)
                .fleetText(.aux)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
                .disabled(claudePasteBusy)
                .onChange(of: claudePasteCode) { _, _ in claudePasteError = nil }

              Button {
                let code = claudePasteCode.trimmingCharacters(in: .whitespacesAndNewlines)
                // Wipe transient pasted code immediately on submission.
                claudePasteCode = ""
                guard !code.isEmpty else { return }
                claudePasteBusy = true
                claudePasteError = nil
                Task {
                  let result = await extrasStore.submitClaudeLoginCode(code)
                  claudePasteBusy = false
                  if result != .accepted {
                    claudePasteError = result
                  }
                }
              } label: {
                SettingsPrimaryLabel(title: strings.modelsProvidersLoginPasteSubmit, isBusy: claudePasteBusy)
              }
              .buttonStyle(.plain)
              .disabled(claudePasteBusy || claudePasteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            if let claudePasteError {
              Text(claudePasteError == .invalid ? strings.modelsProvidersLoginPasteInvalid : strings.modelsProvidersLoginPasteFailed)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.coral)
            }
          }
        }

      case .failed(let reason, let intent):
        Text(strings.modelsProvidersLoginFailure(reason))
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.coral)
        HStack(spacing: 10) {
          Button {
            extrasStore.resetOAuthLogin(provider: provider)
            Task { await extrasStore.startOAuthLogin(provider: provider, intent: intent) }
          } label: {
            SettingsPrimaryLabel(title: strings.modelsProvidersLoginRetry)
          }
          .buttonStyle(.plain)
          .disabled(!extrasStore.canWrite)

          Button {
            extrasStore.resetOAuthLogin(provider: provider)
          } label: {
            Text(strings.modelsProvidersLoginCancel)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
          .buttonStyle(.plain)
        }

      case .signedIn:
        Text(strings.modelsProvidersLoginSignedIn)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
      }
    }
    .padding(16)
  }

  private func providerStatusText(_ status: String?) -> String {
    switch status {
    case "ok", "stale": return strings.modelsProvidersSignedIn
    case "expired": return strings.usageExpired
    default: return strings.modelsProvidersSignedOut
    }
  }
}

// MARK: - 3. CLI Runtimes Sheet (Read-Only)

struct SettingsCliRuntimesSheet: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  @Environment(\.dismiss) private var dismiss
  @State private var expandedRuntimeIds: Set<String> = []
  @State private var copiedCommandKey: String?

  private var resolvedLanguage: ResolvedSettingsLanguage {
    displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier)
  }

  private var strings: SettingsStrings {
    SettingsStrings(language: resolvedLanguage)
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          HStack(spacing: 8) {
            if let snapshot = extrasStore.cliRuntimes {
              Text(strings.modelsRuntimesCheckedAt(formatTime(snapshot.checkedAt)))
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
                .padding(.leading, 4)
            }
            Spacer(minLength: 0)
            SettingsRefreshButton(label: strings.modelsRuntimesRecheck, isBusy: extrasStore.cliRuntimesLoading) {
              Task { await extrasStore.loadCliRuntimes(refresh: true) }
            }
            .disabled(extrasStore.cliRuntimesLoading)
          }

          Text(strings.modelsRuntimesNote)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 4)

          if let snapshot = extrasStore.cliRuntimes {
            if !snapshot.canManage {
              SettingsNote(strings.modelsRuntimesRemoteNote).padding(.horizontal, FleetSpace.xs - FleetSpace.l)
            }

            SettingsGroup {
              ForEach(Array(snapshot.runtimes.enumerated()), id: \.element.id) { index, item in
                if index > 0 { SettingsRowLine() }
                runtimeRow(item)
              }
            }
          } else if extrasStore.cliRuntimesLoading {
            SettingsGroup {
              Text(strings.modelsRuntimesLoading)
                .fleetText(.body)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
          } else {
            SettingsGroup {
              VStack(alignment: .leading, spacing: 8) {
                Text(extrasStore.cliRuntimesError ?? strings.modelsRuntimesUnavailable)
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.coral)
                Button(strings.retry) {
                  Task { await extrasStore.loadCliRuntimes(refresh: true) }
                }
                .fleetText(.aux, weight: .medium)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(16)
            }
          }
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, FleetSpace.l)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.modelsRuntimesTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.close) { dismiss() }
        }
      }
    }
    .task(id: extrasStore.sessionEpoch) {
      await extrasStore.loadCliRuntimes(refresh: false)
    }
  }

  private func runtimeRow(_ item: SettingsCliRuntimeItem) -> some View {
    let isExpanded = expandedRuntimeIds.contains(item.id)
    let statusColor: Color = {
      switch item.status {
      case "installed": return FleetPalette.secondary
      case "update_available", "unsupported": return FleetPalette.warn
      case "missing": return FleetPalette.secondary
      default: return FleetPalette.coral
      }
    }()
    let versionText: String = {
      let installed = item.installedVersion.map { "v\($0)" }
      let latest = item.latestVersion.map { "v\($0)" }
      if (item.status == "update_available" || item.status == "unsupported"),
         let installed, let latest, installed != latest {
        return "\(installed) → \(latest)"
      }
      if let installed { return installed }
      if let latest { return latest }
      return "–"
    }()

    return VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 10) {
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            Text(strings.modelsRuntimeDisplayName(item.id))
              .fleetText(.body, weight: .medium)
              .foregroundStyle(FleetPalette.text)
            Text(item.command)
              .font(.system(.caption, design: .monospaced))
              .foregroundStyle(FleetPalette.secondary)
          }
          Text(versionText)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }
        Spacer(minLength: 0)
        Text(strings.modelsRuntimesStatusLabel(item.status, hasLatest: item.latestVersion != nil))
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(statusColor)
      }

      if let commands = item.manualCommands {
        Button {
          if isExpanded {
            expandedRuntimeIds.remove(item.id)
          } else {
            expandedRuntimeIds.insert(item.id)
          }
        } label: {
          HStack(spacing: 4) {
            Text(strings.modelsRuntimesCommands)
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.text)
            Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
              .font(.system(size: 10, weight: .semibold))
              .foregroundStyle(FleetPalette.text)
          }
        }
        .buttonStyle(.plain)

        if isExpanded {
          VStack(alignment: .leading, spacing: 8) {
            let primaryCommand = (item.status == "missing") ? commands.install : commands.update
            let primaryLabel = (item.status == "missing") ? strings.modelsRuntimesCommandInstall : strings.modelsRuntimesCommandUpdate
            commandCopyRow(key: "\(item.id)-primary", label: primaryLabel, command: primaryCommand)
            if let alt = commands.altInstall, !alt.isEmpty {
              commandCopyRow(key: "\(item.id)-alt", label: strings.modelsRuntimesCommandAltInstall, command: alt)
            }
          }
          .padding(.top, 2)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  private func commandCopyRow(key: String, label: String, command: String) -> some View {
    let isCopied = copiedCommandKey == key
    return VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text(label)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 0)
        Button {
          UIPasteboard.general.string = command
          copiedCommandKey = key
          Task {
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            if copiedCommandKey == key { copiedCommandKey = nil }
          }
        } label: {
          Text(isCopied ? strings.modelsRuntimesCopied : strings.modelsRuntimesCopy)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(isCopied ? FleetPalette.secondary : FleetPalette.text)
        }
        .buttonStyle(.plain)
      }
      Text(command)
        .font(.system(.caption, design: .monospaced))
        .foregroundStyle(FleetPalette.text)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    }
  }

  private func formatTime(_ epochMs: Double) -> String {
    let date = Date(timeIntervalSince1970: epochMs / 1000.0)
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: resolvedLanguage == .ko ? "ko_KR" : "en_US")
    formatter.timeStyle = .short
    formatter.dateStyle = .none
    return formatter.string(from: date)
  }
}

// MARK: - 4. Compact Timing Sheet (`compactCeiling`)

struct SettingsCompactTimingSheet: View {
  @ObservedObject var extrasStore: ConsoleExtrasStore
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: String

  @Environment(\.dismiss) private var dismiss
  @State private var selectedPreviewModelId: String = ""
  @State private var dragCustomPercent: Double? = nil

  private enum PolicyOption: String, CaseIterable {
    case auto
    case early
    case late
    case custom
  }

  private struct PreviewCandidate: Identifiable {
    let id: String
    let providerId: String?
    let name: String
    let contextWindow: Int
  }

  private var strings: SettingsStrings {
    SettingsStrings(language: displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier))
  }

  private var currentCeiling: SettingsCompactCeiling {
    extrasStore.agentSettings?.compactCeiling ?? .auto
  }

  private var currentPolicy: PolicyOption {
    switch currentCeiling {
    case .auto: return .auto
    case .early: return .early
    case .late: return .late
    case .custom: return .custom
    }
  }

  private var previewCandidates: [PreviewCandidate] {
    var result: [PreviewCandidate] = []
    var seen: Set<String> = []
    if let settings = extrasStore.agentSettings {
      for provider in settings.catalogProviders {
        for model in provider.models {
          if let ctx = model.contextWindow, ctx > 0, seen.insert(model.id).inserted {
            result.append(PreviewCandidate(id: model.id, providerId: provider.id, name: model.name, contextWindow: ctx))
          }
        }
      }
    }
    if result.isEmpty {
      for group in extrasStore.modelGroups {
        for row in group.rows {
          if let ctx = row.contextWindow, ctx > 0, seen.insert(row.id).inserted {
            result.append(PreviewCandidate(id: row.id, providerId: group.id, name: row.label, contextWindow: ctx))
          }
        }
      }
    }
    return result
  }

  private var duplicatePreviewNames: Set<String> {
    var counts: [String: Int] = [:]
    for candidate in previewCandidates {
      counts[candidate.name, default: 0] += 1
    }
    return Set(counts.filter { $0.value > 1 }.keys)
  }

  private func previewCandidateLabel(_ candidate: PreviewCandidate) -> String {
    if duplicatePreviewNames.contains(candidate.name), let providerId = candidate.providerId {
      return "\(candidate.name) (\(strings.providerDisplayName(providerId)))"
    }
    return candidate.name
  }

  private var selectedPreview: PreviewCandidate? {
    previewCandidates.first(where: { $0.id == selectedPreviewModelId }) ?? previewCandidates.first
  }

  private var previewWindow: Int {
    selectedPreview?.contextWindow ?? SettingsCompactTimingRules.defaultPreviewWindow
  }

  private var liveCeiling: SettingsCompactCeiling {
    if currentPolicy == .custom, let drag = dragCustomPercent {
      return .custom(SettingsCompactTimingRules.clampCustom(Int(drag.rounded())))
    }
    return currentCeiling
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if !extrasStore.canWrite {
            HStack(spacing: 8) {
              Image(systemName: "lock.fill")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
              Text(strings.modelsReadOnlyBanner)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
              Spacer(minLength: 0)
            }
            .padding(12)
            .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }

          Text(strings.modelsCompactHelp)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 4)

          if let error = extrasStore.compactCeilingError {
            Text(error)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.coral)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(12)
              .background(FleetPalette.coral.opacity(0.1), in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }

          modeSelectionCard
          previewAndReadoutCard
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, FleetSpace.l)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.modelsCompactTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.close) { dismiss() }
        }
      }
    }
  }

  private var modeSelectionCard: some View {
    SettingsGroup {
      VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 6) {
          modePill(.auto, label: strings.modelsCompactAuto)
          modePill(.early, label: strings.modelsCompactEarly)
          modePill(.late, label: strings.modelsCompactLate)
          modePill(.custom, label: strings.modelsCompactCustom)
        }

        if currentPolicy == .auto {
          Text(strings.modelsCompactAutoDetail)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }

        if currentPolicy == .custom {
          let currentSliderValue: Double = {
            if let dragCustomPercent { return dragCustomPercent }
            if case .custom(let pct) = currentCeiling { return Double(pct) }
            return 94.0
          }()
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              Text("70%")
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
              Spacer(minLength: 0)
              Text("\(Int(currentSliderValue.rounded()))%")
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.text)
              Spacer(minLength: 0)
              Text("99%")
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
            }
            Slider(
              value: Binding(
                get: { currentSliderValue },
                set: { dragCustomPercent = $0 }
              ),
              in: Double(SettingsCompactTimingRules.customMin)...Double(SettingsCompactTimingRules.customMax),
              step: 1,
              onEditingChanged: { editing in
                if !editing, let committed = dragCustomPercent {
                  let clamped = SettingsCompactTimingRules.clampCustom(Int(committed.rounded()))
                  dragCustomPercent = nil
                  Task { _ = await extrasStore.saveCompactCeiling(.custom(clamped)) }
                }
              }
            )
            .tint(FleetPalette.secondary)
            .disabled(!extrasStore.canWrite || extrasStore.compactCeilingSaving)
          }
        }
      }
      .padding(16)
    }
  }

  private func modePill(_ option: PolicyOption, label: String) -> some View {
    let selected = currentPolicy == option
    return Button {
      dragCustomPercent = nil
      let target: SettingsCompactCeiling
      switch option {
      case .auto: target = .auto
      case .early: target = .early
      case .late: target = .late
      case .custom:
        switch currentCeiling {
        case .custom(let pct): target = .custom(pct)
        case .early: target = .custom(SettingsCompactTimingRules.earlyPercent)
        case .late: target = .custom(SettingsCompactTimingRules.latePercent)
        case .auto: target = .custom(94)
        }
      }
      Task { _ = await extrasStore.saveCompactCeiling(target) }
    } label: {
      Text(label)
        .fleetText(.aux, weight: selected ? .medium : .regular)
        .foregroundStyle(selected ? FleetPalette.text : FleetPalette.secondary)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(selected ? FleetPalette.raised : .clear, in: Capsule())
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!extrasStore.canWrite || extrasStore.compactCeilingSaving)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private var previewAndReadoutCard: some View {
    let at = SettingsCompactTimingRules.compactAtTokens(window: previewWindow, ceiling: liveCeiling)
    let shownPct = SettingsCompactTimingRules.shownPercent(window: previewWindow, ceiling: liveCeiling)
    let crowded = SettingsCompactTimingRules.isCrowded(window: previewWindow, ceiling: liveCeiling)
    let lateBeforeAuto = SettingsCompactTimingRules.isLateBeforeAuto(window: previewWindow, ceiling: liveCeiling)
    let barColor: Color = crowded ? FleetPalette.warn : FleetPalette.text

    return SettingsGroup {
      VStack(alignment: .leading, spacing: 14) {
        if !previewCandidates.isEmpty {
          VStack(alignment: .leading, spacing: 6) {
            Text(strings.modelsCompactPreviewModel)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.text)
            Menu {
              Picker(strings.modelsCompactPreviewModel, selection: Binding(
                get: { selectedPreview?.id ?? "" },
                set: { selectedPreviewModelId = $0 }
              )) {
                ForEach(previewCandidates) { candidate in
                  Text("\(previewCandidateLabel(candidate)) · \(ModelsBadgeHelper.formatContextWindow(candidate.contextWindow))")
                    .tag(candidate.id)
                }
              }
            } label: {
              if let candidate = selectedPreview {
                HStack(spacing: 6) {
                  Text(previewCandidateLabel(candidate))
                    .lineLimit(1).truncationMode(.middle).minimumScaleFactor(0.85)
                  Spacer(minLength: 0)
                  Text(ModelsBadgeHelper.formatContextWindow(candidate.contextWindow)).fixedSize()
                  Image(systemName: "chevron.up.chevron.down")
                }
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.text)
                .frame(minHeight: 36)
              }
            }
          }
        } else {
          HStack {
            Text(strings.modelsCompactPreviewModel)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.text)
            Spacer(minLength: 8)
            Text(strings.modelsCompactDefaultPreview)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
        }

        GeometryReader { geo in
          ZStack(alignment: .leading) {
            Capsule().fill(Color.primary.opacity(0.1))
            Capsule()
              .fill(barColor)
              .frame(width: max(0, geo.size.width * CGFloat(max(0, min(100, shownPct))) / 100.0))
          }
        }
        .frame(height: 8)

        HStack(spacing: 12) {
          statColumn(label: strings.modelsCompactAtLabel, value: SettingsCompactTimingRules.formatTokens(at))
          statColumn(label: strings.modelsCompactRatioLabel, value: "\(shownPct)%")
          statColumn(label: strings.modelsCompactWindowLabel, value: ModelsBadgeHelper.formatContextWindow(previewWindow))
        }

        if crowded {
          Text(strings.modelsCompactCrowdWarning)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.warn)
            .fixedSize(horizontal: false, vertical: true)
        } else if lateBeforeAuto {
          let autoAt = SettingsCompactTimingRules.compactAtTokens(window: previewWindow, ceiling: .auto)
          Text(
            strings.modelsCompactLateBeforeAutoWarning(
              late: SettingsCompactTimingRules.formatTokens(at),
              auto: SettingsCompactTimingRules.formatTokens(autoAt)
            )
          )
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
        }
      }
      .padding(16)
    }
  }

  private func statColumn(label: String, value: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(label)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
      Text(value)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

#endif
