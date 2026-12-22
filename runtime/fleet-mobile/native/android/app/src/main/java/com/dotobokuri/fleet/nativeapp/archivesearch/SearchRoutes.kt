package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import com.dotobokuri.fleet.nativeapp.settings.DeviceColorMode
import com.dotobokuri.fleet.nativeapp.settings.ProjectedSettingsRow
import com.dotobokuri.fleet.nativeapp.settings.ResolvedLanguage
import com.dotobokuri.fleet.nativeapp.settings.SettingsChoicePopupKind
import com.dotobokuri.fleet.nativeapp.settings.SettingsCoordinator
import com.dotobokuri.fleet.nativeapp.settings.SettingsListViewState
import com.dotobokuri.fleet.nativeapp.settings.SettingsMoreProvider
import com.dotobokuri.fleet.nativeapp.settings.SettingsUiState

internal class SearchRoutes(
  val settings: SettingsCoordinator,
  val openFlow: (() -> Unit)?,
  val openAdmiral: (() -> Unit)?,
  val openAttention: (() -> Unit)?,
)

internal val LocalSearchRoutes = compositionLocalOf<SearchRoutes?> { null }

internal enum class ShortcutKind { ADMIRAL, SETTING, COMMAND }

internal data class SearchShortcut(
  val id: String,
  val kind: ShortcutKind,
  val label: String,
  val aliases: List<String>,
  val run: () -> Unit,
)

internal fun List<SearchShortcut>.matching(query: String): List<SearchShortcut> {
  val commandsOnly = query.startsWith('>')
  val candidates = filter {
    if (commandsOnly) it.kind == ShortcutKind.COMMAND else query.isNotEmpty() || it.kind == ShortcutKind.ADMIRAL
  }
  return PaletteQuery(query.removePrefix(">")).ranked(candidates) { listOf(it.label) + it.aliases }
}

@Composable
internal fun searchShortcuts(
  full: Boolean,
  korean: Boolean,
  openArchive: (() -> Unit)?,
): List<SearchShortcut> {
  val routes = LocalSearchRoutes.current ?: return emptyList()
  val settings = routes.settings
  val state by settings.state.collectAsState()
  return remember(routes, state, full, korean, openArchive) {
    buildShortcuts(routes, state, full, korean, openArchive)
  }
}

internal fun buildShortcuts(
  routes: SearchRoutes,
  state: SettingsUiState,
  full: Boolean,
  korean: Boolean,
  openArchive: (() -> Unit)?,
): List<SearchShortcut> = buildList {
  val settings = routes.settings
  val epoch = state.visitEpoch
  val version = state.registry.registrationVersion
  fun shortcut(
    id: String, ko: String, en: String, kind: ShortcutKind = ShortcutKind.COMMAND,
    aliases: List<String> = emptyList(), run: () -> Unit,
  ) {
    val other = if (korean) en else ko
    add(SearchShortcut(id, kind, if (korean) ko else en, listOf(other) + aliases, run))
  }
  if (full) {
    routes.openAdmiral?.let { shortcut("admiral", "제독", "Admiral", ShortcutKind.ADMIRAL, run = it) }
    routes.openFlow?.let { shortcut("flow", "플로우 열기", "Open Flow", aliases = listOf("전체 목표", "command board"), run = it) }
    routes.openAttention?.let { shortcut("attention", "확인 필요 열기", "Open Attention", run = it) }
  }
  if (full && openArchive != null) shortcut("archive", "보관함 열기", "Open Archive", run = openArchive)
  for ((mode, ko, en) in listOf(
    Triple(DeviceColorMode.DARK, "다크", "Dark"),
    Triple(DeviceColorMode.LIGHT, "라이트", "Light"),
    Triple(DeviceColorMode.SYSTEM, "시스템", "System"),
  )) {
    shortcut("theme-${mode.wireValue}", "테마: $ko", "Switch theme: $en") {
      settings.setColorMode(mode, expectedVisitEpoch = epoch)
    }
  }
  if (!state.registry.rootEnabled) return@buildList
  shortcut("settings", "설정 열기", "Open Settings") { settings.openSettingsRoot() }
  // Project with an empty Settings query to inherit the live permission and registration filters.
  val rows = settings.projectList(state.copy(listViewState = SettingsListViewState())).groups.flatMap { it.rows }
  for (row in rows.distinctBy { it.id }) {
    when (row) {
      is ProjectedSettingsRow.ChoiceRow -> {
        if (!row.enabled) continue
        val (ko, en) = when (row.popupKind) {
          SettingsChoicePopupKind.COLOR_MODE -> "기기 외관 · 색상 모드" to "Appearance · Color mode"
          SettingsChoicePopupKind.FONT_SCALE -> "글자 크기" to "Text size"
          SettingsChoicePopupKind.LANGUAGE -> if (full) "언어" to "Language" else continue
        }
        shortcut(row.id, ko, en, ShortcutKind.SETTING, listOf(row.title, "설정 $ko", "Settings $en")) {
          if (settings.state.value.visitEpoch == epoch && settings.openSettingsRoot()) {
            settings.openChoicePopup(row.popupKind, epoch)
          }
        }
      }
      is ProjectedSettingsRow.SectionRow -> {
        if (!full && row.id != "help") continue
        val section = row.destination
        val ko = section.title(ResolvedLanguage.KO)
        val en = section.title(ResolvedLanguage.EN)
        val command = when (row.id) {
          SettingsMoreProvider.SECTION_USAGE_ID -> "사용량 열기" to "Open Usage"
          SettingsMoreProvider.SECTION_MODELS_ID -> "모델 열기" to "Open Models"
          "whatsnew" -> "새 기능 보기" to "What's New"
          else -> null
        }
        val aliases = section.keywords + listOf("설정 $ko", "Settings $en") +
          if (row.id == "experiments") listOf("실험 기능 제독", "Admiral experiments") else emptyList()
        shortcut("section-${row.id}", command?.first ?: ko, command?.second ?: en,
          if (command == null) ShortcutKind.SETTING else ShortcutKind.COMMAND, aliases) {
          settings.openSettingsSection(row.id, expectedRegistrationVersion = version, expectedVisitEpoch = epoch)
        }
      }
      is ProjectedSettingsRow.ActionRow,
      is ProjectedSettingsRow.ToggleRow -> Unit
    }
  }
}
