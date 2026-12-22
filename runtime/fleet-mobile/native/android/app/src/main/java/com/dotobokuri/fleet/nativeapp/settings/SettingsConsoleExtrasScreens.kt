package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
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

  val ko = language == ResolvedLanguage.KO
  var locale by remember(state.sessionEpoch, language) { mutableStateOf(language) }
  var selectedId by remember(state.sessionEpoch) { mutableStateOf<String?>(null) }
  val notes = state.releaseNotes
  val index = notes.indexOfFirst { it.id == selectedId }.coerceAtLeast(0)
  val selected = notes.getOrNull(index)
  val fallback = state.releaseNotesLocale == "ko" && selected?.localizationFallback == true

  LaunchedEffect(state.sessionEpoch, locale) { controller.loadReleaseNotes(locale) }

  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      for (option in listOf(ResolvedLanguage.EN, ResolvedLanguage.KO)) {
        FilterChip(
          enabled = !state.releaseNotesLoading,
          selected = locale == option,
          onClick = {
            if (locale == option && fallback) controller.loadReleaseNotes(locale, force = true)
            else locale = option
          },
          label = { Text(if (option == ResolvedLanguage.KO) "한국어" else "EN") },
        )
      }
      Spacer(Modifier.weight(1f))
      IconButton(enabled = !state.releaseNotesLoading, onClick = { controller.loadReleaseNotes(locale, force = true) }) {
        if (state.releaseNotesLoading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        else Icon(Icons.Rounded.Refresh, if (ko) "새로고침" else "Refresh")
      }
    }
    if (state.releaseNotesError != null) {
      ExtrasErrorBanner(strings.whatsNewLoadFailed, strings.retryAction, { controller.loadReleaseNotes(locale, force = true) })
    }
    if (selected == null) {
      if (state.releaseNotesError == null) Text(if (state.releaseNotesLoading) strings.whatsNewLoading else strings.whatsNewEmpty)
      return@Column
    }
    ReleaseSelector(notes, index, ko) { selectedId = it.id }
    val groups = remember(selected, ko) { selected.productGroups(ko) }
    var tab by remember(selected.id) { mutableStateOf("overview") }
    val active = groups.firstOrNull { it.id == tab }
    val tabs = rememberLazyListState()
    LaunchedEffect(selected.id, active) {
      if (active == null) tab = "overview"
      tabs.scrollToItem(if (active == null) 0 else groups.indexOf(active) + 1)
    }
    LazyRow(Modifier.fillMaxWidth(), state = tabs, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      item {
        FilterChip(active == null, { tab = "overview" }, { Text(if (ko) "개요" else "Overview") })
      }
      items(groups, key = { it.id }) { group ->
        FilterChip(active == group, { tab = group.id }, { Text(group.label) })
      }
    }
    if (state.releaseNotesStale) ReleaseNotice(if (ko) "저장된 새 기능을 표시하고 있어요. 최신 내용이 아닐 수 있어요."
      else "Showing saved release notes. They may be out of date.")
    if (fallback) ReleaseNotice(if (ko) "한국어 번역이 없어 영어로 표시해요." else "Korean is unavailable. Showing English instead.")
    if (active == null) {
      groups.forEach { group ->
        val items = group.sections.flatMap { it.items }
        if (items.isNotEmpty()) {
          ExtrasCard(Modifier.clickable { tab = group.id }) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
              Row(verticalAlignment = Alignment.CenterVertically) {
                val label = if (group.id != "all-updates") group.label else if (ko) "제품 분류 이전 업데이트" else "Pre-product-grouping updates"
                Text(label, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                Text(if (ko) "${items.size}건" else "${items.size} " + if (items.size == 1) "update" else "updates",
                  style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                Icon(Icons.Rounded.ChevronRight, null)
              }
              Text(items.first().text, style = MaterialTheme.typography.bodyMedium)
            }
          }
        }
      }
    } else {
      active.sections.forEach { section ->
        ExtrasCard {
          Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(strings.releaseNoteHeading(section.heading), style = MaterialTheme.typography.titleSmall)
            section.items.forEach { item ->
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("•")
                Text(item.text, style = MaterialTheme.typography.bodyMedium)
              }
            }
          }
        }
      }
    }
  }
}

private data class ReleaseGroup(val id: String, val label: String, val sections: List<SettingsReleaseNoteSection>)

private fun SettingsReleaseNote.productGroups(ko: Boolean): List<ReleaseGroup> = buildList {
  fun matching(product: String?) = sections.mapNotNull { section ->
    val items = section.items.filter { it.product == product }
    if (items.isEmpty()) null else section.copy(items = items)
  }
  for ((id, label) in listOf("fleet-cli" to "Fleet CLI", "fleet-console" to "Fleet Console",
    "fleet-desktop" to "Fleet Desktop", "fleet-mobile" to "Fleet Mobile")) {
    val filtered = matching(id)
    if (filtered.isNotEmpty()) add(ReleaseGroup(id, label, filtered))
  }
  val legacy = matching(null)
  if (isEmpty()) add(ReleaseGroup("all-updates", if (ko) "전체 업데이트" else "All updates", legacy))
  else if (legacy.isNotEmpty()) add(ReleaseGroup("other-updates", if (ko) "기타 업데이트" else "Other updates", legacy))
}

@Composable
private fun ReleaseNotice(message: String) {
  Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(12.dp)) {
    Text(message, Modifier.fillMaxWidth().padding(12.dp), style = MaterialTheme.typography.bodySmall)
  }
}

@Composable
private fun ReleaseSelector(notes: List<SettingsReleaseNote>, index: Int, ko: Boolean, select: (SettingsReleaseNote) -> Unit) {
  var open by remember { mutableStateOf(false) }
  val page = index / 10
  val total = (notes.size + 9) / 10
  fun title(note: SettingsReleaseNote): String {
    val version = if (note.version != "Unreleased") "v${note.version}" else if (ko) "출시 예정" else "Unreleased"
    return version + (note.date?.let { " · $it" } ?: "")
  }
  Box {
    OutlinedButton({ open = true }, Modifier.fillMaxWidth()) {
      Text(title(notes[index]), Modifier.weight(1f))
      Icon(Icons.Rounded.ExpandMore, null)
    }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
      notes.drop(page * 10).take(10).forEach { note ->
        DropdownMenuItem(text = { Text(title(note)) }, onClick = { open = false; select(note) })
      }
    }
  }
  if (total > 1) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
      IconButton({ select(notes[(page - 1) * 10]) }, enabled = page > 0) {
        Icon(Icons.Rounded.ChevronLeft, if (ko) "최신 버전 쪽으로" else "Newer versions")
      }
      Text("${page + 1} / $total")
      IconButton({ select(notes[(page + 1) * 10]) }, enabled = page + 1 < total) {
        Icon(Icons.Rounded.ChevronRight, if (ko) "이전 버전 쪽으로" else "Older versions")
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
    val uri = LocalUriHandler.current
    val ko = strings.language == ResolvedLanguage.KO
    val repo = "https://github.com/sbluemin/fleet-harness"
    var linkFailed by remember { mutableStateOf(false) }
    ExtrasCard {
      for ((label, url) in listOf(
        (if (ko) "GitHub 저장소" else "GitHub repository") to repo,
        (if (ko) "최신 릴리스" else "Latest release") to "$repo/releases/latest",
      )) {
        TextButton(onClick = { linkFailed = runCatching { uri.openUri(url) }.isFailure }, modifier = Modifier.fillMaxWidth()) {
          Text(label)
        }
      }
    }
    if (linkFailed) Text(if (ko) "링크를 열 수 없어요." else "Could not open the link.", color = MaterialTheme.colorScheme.error)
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
        ConsoleUpdateActions(state, strings, controller)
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

@Composable
private fun ConsoleUpdateActions(
  state: SettingsConsoleExtrasState,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
) {
  val ko = strings.language == ResolvedLanguage.KO
  val offer = state.offer
  var confirming by remember(offer) { mutableStateOf(false) }
  val progress = state.updateProgress
  val reason = state.updateCheckError ?: state.updateBlock
  val latest = state.effectiveLatestVersion
  val busy = progress?.busy == true || state.updateChecking || state.statusLoading
  val message = when {
    state.updateChecking -> strings.checkingUpdate
    progress != null -> when (progress.step) {
      "silent" -> if (ko) "아직 결과를 확인하지 못했어요. PC에서 Console이 실행 중인지 확인해 주세요."
        else "Still waiting for an update result. Check that Console is running on the PC."
      "reconnecting" -> if (ko) "이 Console에 다시 연결하고 있어요." else "Waiting for this Console to reconnect."
      "downloading" -> if (ko) "업데이트를 다운로드하고 있어요." else "Downloading the update."
      "stopping" -> if (ko) "Console을 종료하고 있어요." else "Stopping Console."
      "installing", "starting" -> if (ko) "업데이트를 설치하고 있어요." else "Installing the update."
      "verifying" -> if (ko) "새 버전을 확인하고 있어요." else "Verifying the new version."
      "completed" -> if (ko) "v${progress.target} 업데이트가 완료됐어요." else "Updated to v${progress.target}."
      "failed", "unconfirmed" -> {
        val detail = progress.reason?.let { updateReason(it, strings) }.orEmpty()
        val outcome = if (progress.step == "failed") {
          if (ko) "업데이트에 실패했어요." else "Update failed."
        } else if (ko) "업데이트 결과를 확인하지 못했어요." else "Update result unconfirmed."
        "$outcome $detail".trim()
      }
      else -> if (ko) "업데이트를 준비하고 있어요." else "Preparing the update."
    }
    state.statusLoading -> strings.consoleStatusLoading
    reason != null -> updateReason(reason, strings)
    state.effectiveUpdateAvailable && latest != null -> strings.updateAvailableLabel(latest)
    else -> strings.upToDate
  }
  Text(message, style = MaterialTheme.typography.bodyMedium)
  if (busy) {
    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
  } else if (state.canWriteSession && reason != "local_channel" && reason != "monitoring_read_only") {
    if (offer != null) {
      Button(onClick = { confirming = true }, modifier = Modifier.fillMaxWidth()) {
        Text(if (ko) "업데이트" else "Update")
      }
    }
    OutlinedButton(onClick = controller::checkForUpdates, modifier = Modifier.fillMaxWidth()) { Text(strings.checkNow) }
  }
  if (confirming && offer != null) {
    AlertDialog(
      onDismissRequest = { confirming = false },
      title = { Text("Console v${offer.version} → v${offer.target}") },
      text = {
        val warning = if (ko) "이 Console을 업데이트하고 다시 시작할까요? 실행 중인 모든 세션이 종료돼요."
          else "Restart this Console to update it? All running sessions on it will end."
        val node = if (offer.policy.installation != "desktop-wsl") "" else if (ko)
          " Windows Desktop이 Node도 함께 업데이트할 수 있어요." else " Windows Desktop may also update Node."
        Text(warning + node)
      },
      confirmButton = {
        TextButton(onClick = { confirming = false; controller.applyUpdate(offer) }) {
          Text(if (ko) "업데이트하고 다시 시작" else "Update and restart")
        }
      },
      dismissButton = { TextButton(onClick = { confirming = false }) { Text(if (ko) "취소" else "Cancel") } },
    )
  }
}

private fun updateReason(code: String, strings: SettingsStrings): String {
  val ko = strings.language == ResolvedLanguage.KO
  return when (code) {
    "local_channel" -> if (ko) "로컬 개발 빌드는 Console에서 업데이트할 수 없어요." else "Local development builds are not updated from the console."
    "monitoring_read_only" -> if (ko) "읽기 전용 연결에서는 업데이트할 수 없어요." else "Read-only connections cannot update Console."
    "unauthorized" -> if (ko) "인증이 만료됐어요. 이 Console에 다시 연결해 주세요." else "Authorization expired. Reconnect to this Console."
    "manager_unavailable", "manager_lost" -> if (ko) "관리 Desktop에 연결할 수 없어요. 잠시 후 다시 확인하세요." else "Can’t reach the managing Desktop. Check again in a moment."
    "manager_busy" -> if (ko) "관리 Desktop이 다른 작업 중이에요. 잠시 뒤 확인하세요." else "The managing Desktop is busy. Check again later."
    "manager_timeout" -> if (ko) "관리 Desktop이 시간 내에 요청을 수락하지 않았어요." else "The managing Desktop did not accept the update in time."
    "shell_update_required", "managed_runtime_update_requires_relaunch" -> if (ko) "PC에서 Fleet Desktop을 먼저 업데이트하고 다시 시작해 주세요." else "Update and restart Fleet Desktop on the PC first."
    "unverified_installation" -> if (ko) "Console의 설치를 확인할 수 없어요." else "The Console installation could not be verified."
    "target_changed", "version_mismatch" -> if (ko) "Console 또는 대상 버전이 달라졌어요. 다시 확인해 주세요." else "The Console or target version changed. Check again."
    "registry_unreachable", "network_error" -> if (ko) "네트워크 연결을 확인한 뒤 다시 시도해 주세요." else "Check the network connection and try again."
    "update_not_available" -> strings.upToDate
    "update_already_in_progress" -> if (ko) "이미 업데이트 중이에요." else "An update is already in progress."
    "invalid_update_response" -> if (ko) "이 Console의 업데이트 정보를 확인할 수 없어요." else "This Console’s update information could not be verified."
    "restart_failed" -> if (ko) "PC에서 Console을 다시 시작해 주세요." else "Restart Console on the PC."
    "install_failed", "install-failed" -> if (ko) "설치에 실패했어요." else "Installation failed."
    "download_failed" -> if (ko) "다운로드에 실패했어요." else "Download failed."
    "checksum_mismatch" -> if (ko) "다운로드한 파일의 무결성을 확인할 수 없어요." else "The downloaded file did not pass verification."
    "update_worker_unavailable" -> if (ko) "업데이트 작업을 시작할 수 없어요. PC의 Console을 확인해 주세요." else "Could not start the updater. Check Console on the PC."
    "console_not_ready" -> if (ko) "Console이 준비되면 다시 확인해 주세요." else "Check again once Console is ready."
    "result_unconfirmed" -> ""
    else -> strings.updateCheckFailed
  }
}
