package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.more.MoreTone
import com.dotobokuri.fleet.nativeapp.more.moreToneColors
import kotlin.math.roundToInt

/**
 * 구역 콘텐츠의 세로 스크롤 컨테이너. 호스트(SettingsScreen의 폰·분할 Box)는 스크롤을 주지 않으므로
 * 화면보다 긴 구역(모델 목록·사용량·새 기능 등)이 잘리지 않게 각 구역이 직접 스크롤한다.
 * 호스트가 아니라 구역에서 감싸 Lazy 목록을 쓰는 구역이 와도 중첩 스크롤이 생기지 않게 한다.
 * 여백은 설정 목록(SettingsListContent의 contentPadding 16dp·8dp)과 맞춰 카드가 화면 가장자리에 붙지 않게 한다.
 */
@Composable
private fun ScrollableSectionBody(content: @Composable () -> Unit) {
  Box(
    modifier = Modifier
      .fillMaxSize()
      .verticalScroll(rememberScrollState())
      .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
  ) {
    content()
  }
}

internal fun buildBuiltInConsoleSections(
  extrasController: SettingsConsoleExtrasController,
  coordinator: SettingsCoordinator,
  mobileAppVersion: String? = null,
): List<SettingsSectionDestination> {
  val fullAccessOnly: (SettingsSessionBinding?) -> Boolean = { session ->
    session != null && session.isReadableNow()
  }

  val modelsContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsModelsDetailContent(
        controller = extrasController,
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
      )
    }
  }

  val usageContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsUsageDetailContent(
        controller = extrasController,
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
      )
    }
  }

  val connectivityContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsConnectivityDetailContent(
        controller = extrasController,
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
      )
    }
  }

  val whatsNewContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsWhatsNewDetailContent(
        controller = extrasController,
        language = scope.resolvedLanguage,
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
      )
    }
  }

  val helpContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsHelpDetailContent(
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
      )
    }
  }

  val versionContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsVersionDetailContent(
        controller = extrasController,
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
        mobileAppVersion = mobileAppVersion,
      )
    }
  }

  val experimentsContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsExperimentsDetailContent(
        coordinator = coordinator,
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
      )
    }
  }

  return listOf(
    SettingsSectionDestination(
      id = SettingsMoreProvider.SECTION_MODELS_ID,
      group = SettingsGroupPlacement.AGENT,
      order = -10,
      icon = SettingsRowIcon.MODELS,
      title = { lang -> SettingsStrings.forLanguage(lang).modelsTitle },
      summary = { lang -> SettingsStrings.forLanguage(lang).modelsSubtitle },
      keywords = listOf(
        "models", "model", "roster", "provider", "routing", "pool", "claude", "codex", "antigravity",
        "모델", "로스터", "공급자", "라우팅", "풀",
      ),
      isPromotedTopCard = true,
      isAccessible = fullAccessOnly,
      phoneContent = modelsContent,
      splitContent = modelsContent,
    ),
    SettingsSectionDestination(
      id = SettingsMoreProvider.SECTION_USAGE_ID,
      group = SettingsGroupPlacement.USE,
      order = -1,
      icon = SettingsRowIcon.CHART,
      title = { lang -> SettingsStrings.forLanguage(lang).usageTitle },
      summary = { lang ->
        val strings = SettingsStrings.forLanguage(lang)
        extrasController.quotaSummaryLine(strings) ?: strings.usageSubtitle
      },
      keywords = listOf(
        "usage", "quota", "limit", "claude", "codex", "antigravity", "anthropic", "credit",
        "사용량", "한도", "구독", "크레딧", "지출",
      ),
      isAccessible = fullAccessOnly,
      phoneContent = usageContent,
      splitContent = usageContent,
    ),
    SettingsSectionDestination(
      id = "connectivity",
      group = SettingsGroupPlacement.USE,
      order = 10,
      icon = SettingsRowIcon.REMOTE,
      title = { lang -> SettingsStrings.forLanguage(lang).connectivityTitle },
      summary = { _ -> extrasController.state.value.consoleStatus?.let { ":${it.effectivePort}" } },
      valueInline = true,
      keywords = listOf(
        "connectivity", "console", "port", "remote", "status", "server",
        "연결", "콘솔", "포트", "원격", "상태", "서버",
      ),
      isAccessible = fullAccessOnly,
      phoneContent = connectivityContent,
      splitContent = connectivityContent,
    ),
    SettingsSectionDestination(
      id = "experiments",
      group = SettingsGroupPlacement.USE,
      order = 20,
      icon = SettingsRowIcon.FLASK,
      title = { lang -> SettingsStrings.forLanguage(lang).experimentsTitle },
      summary = { lang ->
        val strings = SettingsStrings.forLanguage(lang)
        coordinator.state.value.serverDisplaySettings?.admiralExperiment?.let { enabled ->
          if (enabled) strings.experimentsAdmiralTitle else strings.toggleOff
        }
      },
      valueInline = true,
      keywords = listOf(
        "experiments", "experiment", "admiral", "beta", "preview", "labs",
        "실험", "실험 기능", "제독", "베타",
      ),
      isAccessible = fullAccessOnly,
      phoneContent = experimentsContent,
      splitContent = experimentsContent,
    ),
    SettingsSectionDestination(
      id = "whatsnew",
      group = SettingsGroupPlacement.ABOUT,
      order = 0,
      icon = SettingsRowIcon.SPARK,
      title = { lang -> SettingsStrings.forLanguage(lang).whatsNewTitle },
      summary = { _ -> extrasController.state.value.consoleStatus?.version },
      valueInline = true,
      keywords = listOf(
        "whatsnew", "release", "notes", "changelog", "update",
        "새 기능", "새로운 기능", "릴리스", "업데이트",
      ),
      isAccessible = fullAccessOnly,
      phoneContent = whatsNewContent,
      splitContent = whatsNewContent,
    ),
    SettingsSectionDestination(
      id = "help",
      group = SettingsGroupPlacement.ABOUT,
      order = 1,
      icon = SettingsRowIcon.HELP,
      title = { lang -> SettingsStrings.forLanguage(lang).helpTitle },
      keywords = listOf("help", "guide", "pairing", "support", "도움말", "가이드", "페어링", "안내"),
      isAccessible = { true },
      phoneContent = helpContent,
      splitContent = helpContent,
    ),
    SettingsSectionDestination(
      id = "version",
      group = SettingsGroupPlacement.ABOUT,
      order = 2,
      icon = SettingsRowIcon.INFO,
      title = { lang -> SettingsStrings.forLanguage(lang).versionTitle },
      summary = { lang ->
        val strings = SettingsStrings.forLanguage(lang)
        val consolePart = extrasController.state.value.consoleStatus?.let { "Console v${it.version}" }
        val appPart = mobileAppVersion?.takeIf { it.isNotBlank() }?.let { "${strings.appVersionLabel} $it" }
        listOfNotNull(consolePart, appPart).takeIf { it.isNotEmpty() }?.joinToString(" · ")
      },
      trailingText = { lang ->
        val extras = extrasController.state.value
        val latest = extras.effectiveLatestVersion
        if (extras.effectiveUpdateAvailable && !latest.isNullOrBlank()) {
          "v$latest ↑"
        } else {
          SettingsStrings.forLanguage(lang).checkNow
        }
      },
      trailingFailed = { extrasController.state.value.updateCheckError != null },
      showDot = { extrasController.state.value.effectiveUpdateAvailable },
      keywords = listOf("version", "update", "about", "console", "app", "버전", "업데이트", "정보", "콘솔", "앱"),
      isAccessible = fullAccessOnly,
      phoneContent = versionContent,
      splitContent = versionContent,
    ),
  )
}

@Composable
internal fun ExtrasCard(
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit,
) {
  Surface(
    modifier = modifier.fillMaxWidth(),
    shape = RoundedCornerShape(20.dp),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      content()
    }
  }
}

@Composable
internal fun ExtrasErrorBanner(
  message: String,
  retryLabel: String,
  onRetry: () -> Unit,
  retryEnabled: Boolean = true,
) {
  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.errorContainer,
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 14.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.weight(1f),
      )
      TextButton(onClick = onRetry, enabled = retryEnabled) {
        Text(text = retryLabel)
      }
    }
  }
}

@Composable
private fun CodexSelectErrorBanner(message: String) {
  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.errorContainer,
  ) {
    Text(
      text = message,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onErrorContainer,
      modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
    )
  }
}

@Composable
internal fun SettingsUsageDetailContent(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
) {
  val state by controller.state.collectAsState()
  val quotaBusy = state.quotaBusy

  LaunchedEffect(state.sessionEpoch) {
    controller.loadQuotaSummary(force = false)
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.End,
    ) {
      TextButton(
        onClick = { controller.loadQuotaSummary(force = true) },
        enabled = !quotaBusy,
      ) {
        if (state.quotaLoading) {
          CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
        } else {
          Icon(imageVector = Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
        }
        Spacer(modifier = Modifier.width(6.dp))
        Text(text = if (state.quotaLoading) strings.usageRefreshing else strings.usageRefresh)
      }
    }

    state.quotaError?.let { error ->
      ExtrasErrorBanner(
        message = error,
        retryLabel = strings.retryAction,
        onRetry = { controller.loadQuotaSummary(force = true) },
        retryEnabled = !quotaBusy,
      )
    }

    val summary = state.quotaSummary
    val hasCodexProvider = summary?.providers?.any { it.id == "codex" } == true
    if (state.codexSelectError != null && !hasCodexProvider) {
      CodexSelectErrorBanner(message = strings.codexSelectErrorMessage(state.codexSelectError!!))
    }

    if (summary != null) {
      summary.providers.forEach { provider ->
        QuotaProviderBlock(
          provider = provider,
          summary = summary,
          quotaBusy = quotaBusy,
          antigravityRefreshing = state.antigravityRefreshing,
          selectingCodexAccountId = state.selectingCodexAccountId,
          codexSelectError = if (provider.id == "codex") state.codexSelectError else null,
          strings = strings,
          onRefreshAntigravity = { controller.refreshAntigravityQuota() },
          onSelectCodexAccount = { accountId -> controller.selectCodexAccount(accountId) },
        )
      }
    } else if (state.quotaLoading) {
      ExtrasCard {
        Text(
          text = strings.usageLoading,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      }
    } else if (state.quotaError == null) {
      ExtrasCard {
        Text(
          text = strings.usageUnavailable,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      }
    }
  }
}

@Composable
private fun QuotaProviderBlock(
  provider: SettingsQuotaProvider,
  summary: SettingsQuotaSummary,
  quotaBusy: Boolean,
  antigravityRefreshing: Boolean,
  selectingCodexAccountId: String?,
  codexSelectError: CodexAccountSelectError?,
  strings: SettingsStrings,
  onRefreshAntigravity: () -> Unit,
  onSelectCodexAccount: (String) -> Unit,
) {
  val isAntigravity = provider.id == "antigravity"
  val codexAccounts = if (provider.id == "codex" && summary.codexAccounts.isNotEmpty()) {
    summary.codexAccounts
  } else {
    emptyList()
  }

  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = strings.providerDisplayName(provider.id),
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      if (!provider.plan.isNullOrBlank() && codexAccounts.isEmpty()) {
        Surface(
          shape = CircleShape,
          color = MaterialTheme.colorScheme.surfaceVariant,
        ) {
          Text(
            text = provider.plan,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
          )
        }
      }
    }

    ExtrasCard {
      if (codexAccounts.isNotEmpty()) {
        val selectAccent = moreToneColors(MoreTone.CERULEAN)
        codexAccounts.forEachIndexed { index, row ->
          if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
          val isSelected = row.id == summary.codexSelectedId
          val canSelect = codexAccounts.size > 1 && !isSelected && !row.needsLogin
          // Multi-account selected and selectable rows share a 48dp header slot so switching
          // between "Active" and "Select" keeps email y, row height, and card height identical.
          val hasSelectionHeaderSlot = codexAccounts.size > 1 && (isSelected || !row.needsLogin)
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(
                start = 16.dp,
                end = 16.dp,
                top = if (hasSelectionHeaderSlot) 2.dp else 12.dp,
                bottom = 12.dp,
              ),
          ) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .then(if (hasSelectionHeaderSlot) Modifier.defaultMinSize(minHeight = 48.dp) else Modifier),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Text(
                text = row.email ?: row.shortTag,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
              )
              if (isSelected) {
                Text(
                  text = strings.usageUsingBadge,
                  style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                  color = MaterialTheme.colorScheme.primary,
                )
              } else if (canSelect) {
                val isSelectingThis = selectingCodexAccountId == row.id
                val pillContainer = if (quotaBusy) {
                  selectAccent.container.copy(alpha = selectAccent.container.alpha * 0.5f)
                } else {
                  selectAccent.container
                }
                val pillContent = if (quotaBusy && !isSelectingThis) {
                  selectAccent.content.copy(alpha = 0.5f)
                } else {
                  selectAccent.content
                }
                Box(
                  modifier = Modifier
                    .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(
                      enabled = !quotaBusy,
                      role = Role.Button,
                      onClick = { onSelectCodexAccount(row.id) },
                    ),
                  contentAlignment = Alignment.CenterEnd,
                ) {
                  Surface(
                    shape = CircleShape,
                    color = pillContainer,
                  ) {
                    Row(
                      modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                      if (isSelectingThis) {
                        CircularProgressIndicator(
                          modifier = Modifier.size(13.dp),
                          strokeWidth = 2.dp,
                          color = pillContent,
                        )
                      }
                      Text(
                        text = strings.usageSelectAccount,
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = pillContent,
                      )
                    }
                  }
                }
              }
            }
            if (!hasSelectionHeaderSlot) {
              Spacer(modifier = Modifier.height(8.dp))
            }
            if (row.quota.hasReadableWindows) {
              Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                row.quota.windows.forEach { window ->
                  QuotaWindowMeter(window = window, strings = strings)
                }
              }
            } else {
              Text(
                text = providerStatusMessage(row.quota, strings),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }
      } else {
        if (provider.hasReadableWindows && provider.spend != null) {
          val spend = provider.spend
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = strings.usageSpendLine(spend.spent, spend.budget),
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurface,
            )
            spend.usedPercent?.let { pct ->
              val clamped = (pct / 100.0).coerceIn(0.0, 1.0).toFloat()
              LinearProgressIndicator(
                progress = { clamped },
                modifier = Modifier
                  .fillMaxWidth()
                  .height(6.dp)
                  .clip(CircleShape),
              )
            }
          }
          if (provider.windows.isNotEmpty() || provider.creditBalance != null) {
            HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
          }
        }

        if (provider.hasReadableWindows) {
          provider.windows.forEachIndexed { index, window ->
            if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
            Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
              QuotaWindowMeter(window = window, strings = strings)
            }
          }
        }

        if (provider.hasReadableWindows && provider.creditBalance != null) {
          if (provider.windows.isNotEmpty()) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
          val cb = provider.creditBalance
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 16.dp, vertical = 12.dp),
          ) {
            Text(
              text = if (cb.unlimited) strings.usageUnlimitedCredits else strings.usageCreditBalance(cb.balance ?: "0"),
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurface,
            )
            if (cb.overageLimitReached) {
              Text(
                text = strings.usageOverageReached,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.error,
              )
            }
          }
        }

        if (provider.hasReadableWindows && provider.status == "stale") {
          HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
          Text(
            text = strings.usageStale,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
          )
        } else if (!provider.hasReadableWindows) {
          Text(
            text = providerStatusMessage(provider, strings),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
          )
        }

        if (isAntigravity) {
          HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
          TextButton(
            onClick = onRefreshAntigravity,
            enabled = !quotaBusy,
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 8.dp, vertical = 4.dp),
          ) {
            if (antigravityRefreshing) {
              CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
              Spacer(modifier = Modifier.width(8.dp))
            }
            Text(text = if (antigravityRefreshing) strings.usageRefreshing else strings.usageAntigravityRefresh)
          }
        }
      }
    }

    if (codexSelectError != null) {
      CodexSelectErrorBanner(message = strings.codexSelectErrorMessage(codexSelectError))
    }
  }
}

@Composable
private fun QuotaWindowMeter(
  window: SettingsQuotaWindow,
  strings: SettingsStrings,
) {
  val label = SettingsConsoleExtrasController.windowTitle(window, strings)
  val clamped = window.usedPercent?.coerceIn(0.0, 100.0)
  val rounded = clamped?.roundToInt()
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  val barColor = when {
    window.pressure == "critical" || (clamped != null && clamped >= 90.0) -> tokens.coral
    window.pressure == "elevated" || (clamped != null && clamped >= 75.0) -> tokens.warn
    else -> MaterialTheme.colorScheme.primary
  }
  val resetText = window.resetsAt?.let { resetsAt ->
    val remaining = resetsAt - System.currentTimeMillis()
    if (remaining > 0L) strings.usageResetIn(strings.usageCountdownText(remaining)) else null
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = label,
        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.weight(1f),
      )
      Text(
        text = rounded?.let { strings.usageUsedPercent(it) } ?: "–",
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = barColor,
      )
    }
    if (resetText != null) {
      Text(
        text = resetText,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    if (clamped != null) {
      LinearProgressIndicator(
        progress = { (clamped / 100.0).toFloat() },
        color = barColor,
        modifier = Modifier
          .fillMaxWidth()
          .height(6.dp)
          .clip(CircleShape),
      )
    }
  }
}

private fun providerStatusMessage(provider: SettingsQuotaProvider, strings: SettingsStrings): String {
  if (provider.id == "antigravity" && provider.status == "not_connected") {
    return strings.usageAntigravityUnqueried
  }
  val msg = provider.message?.trim()
  if (msg != null && (msg == "antigravity_unavailable" || msg.matches(Regex("^[a-z0-9_]+$")))) {
    return strings.usageUnavailable
  }
  return when (provider.status) {
    "signed_out", "not_connected" -> strings.usageSignedOut
    "expired" -> strings.usageExpired
    "no_subscription" -> strings.usageNoSubscription
    "unavailable" -> strings.usageUnavailable
    else -> msg ?: strings.usageUnavailable
  }
}

@Composable
internal fun SettingsModelsDetailContent(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
) {
  val state by controller.state.collectAsState()
  val isRefreshing = state.agentSettingsLoading || state.modelsLoading

  LaunchedEffect(state.sessionEpoch) {
    controller.loadAgentSettings(force = false)
    controller.loadModelRoster(force = false)
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.End,
    ) {
      TextButton(
        onClick = {
          controller.loadAgentSettings(force = true)
          controller.loadModelRoster(force = true)
        },
        enabled = !isRefreshing && !state.routingPoolSaving,
      ) {
        if (isRefreshing) {
          CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
        } else {
          Icon(imageVector = Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
        }
        Spacer(modifier = Modifier.width(6.dp))
        Text(text = if (isRefreshing) strings.usageRefreshing else strings.usageRefresh)
      }
    }

    if (state.isReadOnlySession) {
      Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.secondaryContainer,
      ) {
        Text(
          text = strings.routingPoolReadOnlyHint,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSecondaryContainer,
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
        )
      }
    }

    state.agentSettingsError?.let { error ->
      ExtrasErrorBanner(
        message = error,
        retryLabel = strings.retryAction,
        onRetry = { controller.loadAgentSettings(force = true) },
        retryEnabled = !state.agentSettingsLoading,
      )
    }

    state.routingPoolSaveError?.let {
      Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.errorContainer,
      ) {
        Text(
          text = strings.routingPoolSaveFailed,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onErrorContainer,
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
        )
      }
    }

    val agentSettings = state.agentSettings
    if (agentSettings != null) {
      RoutingPoolManagementContent(
        settings = agentSettings,
        quotaSummary = state.quotaSummary,
        canEdit = state.canWriteSession,
        saving = state.routingPoolSaving,
        strings = strings,
        onAddModel = { controller.addPoolModel(it) },
        onRemoveModel = { controller.removePoolModel(it) },
        onToggleEffort = { modelId, level -> controller.togglePoolEffort(modelId, level) },
        onSelectSpeed = { modelId, speed -> controller.selectPoolSpeed(modelId, speed) },
        onToggleProviderPriority = { controller.togglePoolProviderPriority(it) },
        onMoveModel = { modelId, direction -> controller.movePoolModel(modelId, direction) },
      )
    } else if (state.agentSettingsLoading && !state.agentSettingsLoaded) {
      ExtrasCard {
        Text(
          text = strings.routingPoolLoading,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      }
    } else {
      state.modelsError?.let { error ->
        ExtrasErrorBanner(
          message = error,
          retryLabel = strings.retryAction,
          onRetry = { controller.loadModelRoster(force = true) },
        )
      }

      if (state.modelsLoading && !state.modelsLoaded) {
        ExtrasCard {
          Text(
            text = strings.modelsLoading,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(16.dp),
          )
        }
      } else if (state.modelGroups.isEmpty()) {
        ExtrasCard {
          Text(
            text = strings.modelsEmpty,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(16.dp),
          )
        }
      } else {
        state.modelGroups.forEach { group ->
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = group.label,
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
              )
              Text(
                text = strings.modelsCountLabel(group.rows.size),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }

            ExtrasCard {
              group.rows.forEachIndexed { index, row ->
                if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
                Column(
                  modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                  verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Text(
                      text = row.label,
                      style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                      color = MaterialTheme.colorScheme.onSurface,
                      modifier = Modifier.weight(1f),
                    )
                    row.contextWindow?.takeIf { it > 0 }?.let { ctx ->
                      val formatted = if (ctx >= 1_000_000) "${ctx / 1_000_000}M" else "${(ctx / 1000.0).roundToInt()}K"
                      Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.surfaceVariant,
                      ) {
                        Text(
                          text = formatted,
                          style = MaterialTheme.typography.labelSmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant,
                          modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                        )
                      }
                    }
                  }
                  if (row.efforts.isNotEmpty()) {
                    Text(
                      text = row.efforts.joinToString(" · "),
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun SettingsConnectivityDetailContent(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
) {
  val state by controller.state.collectAsState()

  LaunchedEffect(state.sessionEpoch) {
    controller.loadConsoleStatus(force = false)
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    state.statusError?.let { error ->
      ExtrasErrorBanner(
        message = error,
        retryLabel = strings.retryAction,
        onRetry = { controller.loadConsoleStatus(force = true) },
      )
    }

    val status = state.consoleStatus
    if (status != null) {
      ExtrasCard {
        KeyValueRow(label = strings.consoleNameLabel, value = status.name)
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        KeyValueRow(label = strings.consoleChannelLabel, value = status.channel)
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        KeyValueRow(label = strings.consoleWorkspacesLabel, value = status.workspaces.toString())
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        KeyValueRow(
          label = strings.consolePortModeLabel,
          value = if (status.portMode == "static") strings.consolePortStatic else strings.consolePortDynamic,
        )
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        KeyValueRow(label = strings.consoleEffectivePortLabel, value = status.effectivePort.toString())
      }
      if (!status.portHonored) {
        Text(
          text = strings.consolePortFallbackNote,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.padding(horizontal = 6.dp),
        )
      }
    } else if (state.statusLoading) {
      ExtrasCard {
        Text(
          text = strings.consoleStatusLoading,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      }
    }
  }
}

@Composable
internal fun SettingsWhatsNewDetailContent(
  controller: SettingsConsoleExtrasController,
  language: ResolvedLanguage,
  strings: SettingsStrings,
) {
  val state by controller.state.collectAsState()

  LaunchedEffect(state.sessionEpoch, language) {
    controller.loadReleaseNotes(language = language, force = false)
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    state.releaseNotesError?.let { error ->
      ExtrasErrorBanner(
        message = error,
        retryLabel = strings.retryAction,
        onRetry = { controller.loadReleaseNotes(language = language, force = true) },
      )
    }

    if (state.releaseNotesLoading && state.releaseNotes.isEmpty()) {
      ExtrasCard {
        Text(
          text = strings.whatsNewLoading,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      }
    } else if (state.releaseNotes.isEmpty()) {
      ExtrasCard {
        Text(
          text = strings.whatsNewEmpty,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      }
    } else {
      state.releaseNotes.take(10).forEach { note ->
        ExtrasCard {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth(),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = "v${note.version}",
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
              )
              note.date?.let { date ->
                Text(
                  text = date,
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
            note.sections.forEach { section ->
              Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                  text = strings.releaseNoteHeading(section.heading),
                  style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                section.items.forEach { item ->
                  Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                      text = "•",
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                      text = item,
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurface,
                    )
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun SettingsHelpDetailContent(
  strings: SettingsStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    ExtrasCard {
      strings.helpTopics.forEachIndexed { index, topic ->
        if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 13.dp),
          horizontalArrangement = Arrangement.spacedBy(12.dp),
          verticalAlignment = Alignment.Top,
        ) {
          Icon(
            imageVector = Icons.AutoMirrored.Rounded.HelpOutline,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
          )
          Text(
            text = topic,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
          )
        }
      }
    }
    Text(
      text = strings.helpNote,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 6.dp),
    )
  }
}

@Composable
internal fun SettingsVersionDetailContent(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
  mobileAppVersion: String? = null,
) {
  val state by controller.state.collectAsState()
  val context = LocalContext.current
  val appVersion = remember(context, mobileAppVersion) {
    mobileAppVersion?.takeIf { it.isNotBlank() } ?: runCatching {
      context.packageManager.getPackageInfo(context.packageName, 0).versionName
    }.getOrNull()?.takeIf { it.isNotBlank() }
  }

  LaunchedEffect(state.sessionEpoch) {
    controller.loadConsoleStatus(force = false)
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    ExtrasCard {
      KeyValueRow(
        label = strings.consoleVersionLabel,
        value = state.consoleStatus?.let { "v${it.version}" } ?: "–",
      )
      state.consoleStatus?.channel?.let { channel ->
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        KeyValueRow(label = strings.consoleChannelLabel, value = channel)
      }
      appVersion?.let { ver ->
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        KeyValueRow(label = strings.mobileAppVersionLabel, value = "v$ver")
      }
    }

    ExtrasCard {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        val error = state.updateCheckError
        val latest = state.effectiveLatestVersion
        when {
          error != null -> Text(
            text = error,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
          )
          state.effectiveUpdateAvailable && latest != null -> Text(
            text = strings.updateAvailableLabel(latest),
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.primary,
          )
          state.updateCheckResult != null || state.consoleStatus != null -> Text(
            text = strings.upToDate,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }

        Button(
          onClick = { controller.checkForUpdates() },
          enabled = !state.updateChecking,
          modifier = Modifier.fillMaxWidth(),
        ) {
          if (state.updateChecking) {
            CircularProgressIndicator(
              modifier = Modifier.size(16.dp),
              strokeWidth = 2.dp,
              color = MaterialTheme.colorScheme.onPrimary,
            )
            Spacer(modifier = Modifier.width(8.dp))
          }
          Text(text = if (state.updateChecking) strings.checkingUpdate else strings.checkNow)
        }
      }
    }
  }
}

@Composable
internal fun SettingsExperimentsDetailContent(
  coordinator: SettingsCoordinator,
  strings: SettingsStrings,
) {
  val uiState by coordinator.state.collectAsState()
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  val admiralEnabled = uiState.serverDisplaySettings?.admiralExperiment == true
  val isSaving = DisplaySettingsField.ADMIRAL_EXPERIMENT in uiState.savingFields
  val canToggle = uiState.canWriteAdmiralExperiment &&
    uiState.serverDisplaySettings != null &&
    !uiState.isLoading &&
    uiState.loadError == null &&
    !isSaving
  val hasError = DisplaySettingsField.ADMIRAL_EXPERIMENT in uiState.fieldErrors
  val canRetry = DisplaySettingsField.ADMIRAL_EXPERIMENT in uiState.retryableFields

  LaunchedEffect(uiState.ownerEpoch) {
    if (uiState.serverDisplaySettings == null && !uiState.isLoading) {
      coordinator.loadDisplaySettings()
    }
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Text(
      text = strings.experimentsIntro,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )

    ExtrasCard {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Box(
            modifier = Modifier
              .size(36.dp)
              .clip(CircleShape)
              .background(tokens.warn.copy(alpha = 0.16f)),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              imageVector = Icons.Rounded.AutoAwesome,
              contentDescription = null,
              tint = tokens.warn,
              modifier = Modifier.size(18.dp),
            )
          }

          Column(modifier = Modifier.weight(1f)) {
            Text(
              text = strings.experimentsAdmiralTitle,
              style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
              text = if (admiralEnabled) strings.toggleOn else strings.toggleOff,
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
              color = if (admiralEnabled) tokens.positive else MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }

          Switch(
            checked = admiralEnabled,
            enabled = canToggle,
            onCheckedChange = { next ->
              coordinator.setAdmiralExperiment(next, expectedVisitEpoch = uiState.visitEpoch)
            },
            colors = SwitchDefaults.colors(
              checkedThumbColor = Color.White,
              checkedTrackColor = tokens.settingsAccent,
              checkedBorderColor = tokens.settingsAccent,
              uncheckedThumbColor = tokens.switchOffKnob,
              uncheckedTrackColor = tokens.switchOffTrack,
              uncheckedBorderColor = tokens.switchOffRim,
            ),
            modifier = Modifier.semantics {
              contentDescription = "${strings.experimentsAdmiralTitle} ${if (admiralEnabled) strings.toggleOn else strings.toggleOff}"
            },
          )
        }

        Text(
          text = strings.experimentsAdmiralHelp,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        if (hasError) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = strings.saveAdmiralExperimentFailed,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.weight(1f),
            )
            if (canRetry) {
              TextButton(
                onClick = {
                  coordinator.retryField(
                    field = DisplaySettingsField.ADMIRAL_EXPERIMENT,
                    expectedVisitEpoch = uiState.visitEpoch,
                  )
                },
              ) {
                Text(text = strings.retryAction, color = MaterialTheme.colorScheme.error)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun KeyValueRow(
  label: String,
  value: String,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 13.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    Text(
      text = value,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}
