package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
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
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/**
 * 구역 콘텐츠의 세로 스크롤 컨테이너. 호스트(SettingsScreen의 폰·분할 Box)는 스크롤을 주지 않으므로
 * 화면보다 긴 구역(모델 목록·사용량·새 기능 등)이 잘리지 않게 각 구역이 직접 스크롤한다.
 * 호스트가 아니라 구역에서 감싸 Lazy 목록을 쓰는 구역이 와도 중첩 스크롤이 생기지 않게 한다.
 * 여백은 설정 목록(SettingsListContent의 contentPadding 16dp·8dp)과 맞춰 카드가 화면 가장자리에 붙지 않게 한다.
 */
@Composable
internal fun ScrollableSectionBody(content: @Composable () -> Unit) {
  Box(
    modifier = Modifier
      .fillMaxSize()
      .imePadding()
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

  // Sub-screens outlive the scope that opened them, so each one follows the app language by itself.
  fun subScreen(id: String, title: (SettingsStrings) -> String, content: @Composable (SettingsStrings) -> Unit) =
    SettingsSubScreenEntry(
      id = id,
      title = { title(SettingsStrings.forLanguage(it)) },
      content = {
        val uiState by coordinator.state.collectAsState()
        content(SettingsStrings.forLanguage(uiState.resolvedLanguage))
      },
    )
  val providersScreen = subScreen("models:providers", { it.detail.providersTitle }) { strings ->
    ScrollableSectionBody { SettingsProvidersContent(extrasController, strings) }
  }
  val runtimesScreen = subScreen("models:runtimes", { it.detail.runtimesTitle }) { strings ->
    ScrollableSectionBody { SettingsRuntimesContent(extrasController, strings) }
  }
  val compactScreen = subScreen("models:compact", { it.detail.compactTitle }) { strings ->
    ScrollableSectionBody { SettingsCompactContent(extrasController, strings) }
  }
  fun catalogScreen(scope: SettingsSectionHostScope) =
    subScreen("models:catalog", { it.routingPoolAddHead }) { strings ->
      WithPoolUndo(extrasController, strings) {
        SettingsCatalogContent(extrasController, strings, onOpenProviders = { scope.pushSubScreen(providersScreen) })
      }
    }

  val modelsContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    val strings = SettingsStrings.forLanguage(scope.resolvedLanguage)
    WithPoolUndo(extrasController, strings) {
      SettingsModelsDetailContent(
        controller = extrasController,
        strings = strings,
        onOpenCatalog = { scope.pushSubScreen(catalogScreen(scope)) },
        onOpenProviders = { scope.pushSubScreen(providersScreen) },
        onOpenRuntimes = { scope.pushSubScreen(runtimesScreen) },
        onOpenCompact = { scope.pushSubScreen(compactScreen) },
      )
    }
  }

  val usageContent: @Composable (SettingsSectionHostScope) -> Unit = { scope ->
    ScrollableSectionBody {
      SettingsUsageDetailContent(
        controller = extrasController,
        strings = SettingsStrings.forLanguage(scope.resolvedLanguage),
        onOpenProviders = { scope.pushSubScreen(providersScreen) },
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
        "anthropic", "cli", "runtime", "compact", "api key",
        "모델", "로스터", "공급자", "연결", "라우팅", "풀", "런타임", "압축", "압축 시점",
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
