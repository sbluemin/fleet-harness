package com.dotobokuri.fleet.nativeapp.settings

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.BarChart
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.Extension
import androidx.compose.material.icons.rounded.FormatSize
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.LightMode
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Science
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SettingsEthernet
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.ui.FleetTheme
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * App-wide display environment exposed to consumers outside Settings and More.
 * Auto language resolution must read the OS locale directly, never [LocalFleetDisplayEnvironment].
 */
data class FleetDisplayEnvironment(
  val resolvedLanguage: ResolvedLanguage = ResolvedLanguage.EN,
  val appLightMotionRequest: Boolean? = null,
  val effectiveReducedMotion: Boolean = false,
)

val LocalFleetDisplayEnvironment = staticCompositionLocalOf { FleetDisplayEnvironment() }

@Composable
fun rememberAppLocale(): java.util.Locale =
  LocalFleetDisplayEnvironment.current.resolvedLanguage.toLocale()

@Composable
fun isAppKorean(): Boolean =
  LocalFleetDisplayEnvironment.current.resolvedLanguage.isKorean

/**
 * Shared appearance environment applying device-local `colorMode` and `fontScale`
 * (multiplying the system accessibility font scale rather than overriding it),
 * plus app-wide resolved language and effective reduced-motion state.
 */
@Composable
fun FleetSettingsEnvironment(
  appearance: DeviceAppearancePreferences,
  resolvedLanguage: ResolvedLanguage = ResolvedLanguage.EN,
  appLightMotionRequest: Boolean? = null,
  content: @Composable () -> Unit,
) {
  val darkTheme = appearance.colorMode.isDark(isSystemInDarkTheme())
  val baseDensity = LocalDensity.current
  val scaledDensity = remember(baseDensity.density, baseDensity.fontScale, appearance.fontScale) {
    Density(
      density = baseDensity.density,
      fontScale = resolveEffectiveFontScale(baseDensity.fontScale, appearance.fontScale),
    )
  }
  val effectiveReducedMotion = rememberEffectiveReducedMotion(appLightMotionRequest)
  val displayEnv = remember(resolvedLanguage, appLightMotionRequest, effectiveReducedMotion) {
    FleetDisplayEnvironment(
      resolvedLanguage = resolvedLanguage,
      appLightMotionRequest = appLightMotionRequest,
      effectiveReducedMotion = effectiveReducedMotion,
    )
  }
  CompositionLocalProvider(
    LocalDensity provides scaledDensity,
    LocalFleetDisplayEnvironment provides displayEnv,
  ) {
    FleetTheme(darkTheme = darkTheme, content = content)
  }
}

/**
 * Phone Settings surface: list with bottom search dock, section detail, sub-screens,
 * choice popups, and hardware/gesture Back handling.
 */
@Composable
fun SettingsPhoneScreen(
  coordinator: SettingsCoordinator,
  onLeaveSettings: (SettingsReturnOrigin?) -> Unit,
  modifier: Modifier = Modifier,
) {
  val uiState by coordinator.state.collectAsState()
  val effectiveReducedMotion = rememberEffectiveReducedMotion(uiState.appLightMotionRequest)
  val strings = remember(uiState.resolvedLanguage) {
    SettingsStrings.forLanguage(uiState.resolvedLanguage)
  }

  val regVersion = uiState.registry.registrationVersion
  val visitEpoch = uiState.visitEpoch

  val handleBack: () -> Unit = {
    when (val outcome = coordinator.navigateBackPhone(expectedVisitEpoch = visitEpoch)) {
      is SettingsBackOutcome.LeftSettings -> onLeaveSettings(outcome.returnOrigin)
      else -> Unit
    }
  }

  BackHandler(enabled = uiState.isPhoneOpen, onBack = handleBack)

  val activeSection = remember(uiState.phoneActiveSectionId, uiState.registry, uiState.visitEpoch, uiState.ownerEpoch) {
    coordinator.currentPhoneSection()
  }
  val activeSubScreen = if (activeSection != null) uiState.phoneSubScreens.lastOrNull() else null
  val navLevel = when {
    activeSection == null -> 0
    else -> 1 + uiState.phoneSubScreens.size
  }

  Surface(
    modifier = modifier.fillMaxSize(),
    color = MaterialTheme.colorScheme.background,
  ) {
    Column(modifier = Modifier.fillMaxSize()) {
      SettingsTopBar(
        title = when {
          activeSubScreen != null -> activeSubScreen.title(uiState.resolvedLanguage)
          activeSection != null -> activeSection.title(uiState.resolvedLanguage)
          else -> strings.settingsTitle
        },
        leadingIsMenu = false,
        leadingContentDescription = if (activeSection != null && activeSubScreen == null && !uiState.phoneOpenedDirectDetail) {
          strings.backToSettings
        } else {
          strings.backLabel
        },
        onLeadingClick = handleBack,
        isSaving = uiState.isSavingAny,
        savingLabel = strings.savingStatus,
      )

      val navTarget = Triple(activeSection?.id, if (activeSection != null) uiState.phoneSubScreens.size else 0, navLevel)
      AnimatedContent(
        targetState = navTarget,
        modifier = Modifier.weight(1f).fillMaxWidth(),
        transitionSpec = {
          if (effectiveReducedMotion) {
            fadeIn(tween(60)) togetherWith fadeOut(tween(60))
          } else if (targetState.third >= initialState.third) {
            (slideInHorizontally(tween(260)) { it / 3 } + fadeIn(tween(220))) togetherWith
              (slideOutHorizontally(tween(230)) { -it / 4 } + fadeOut(tween(180)))
          } else {
            (slideInHorizontally(tween(230)) { -it / 4 } + fadeIn(tween(200))) togetherWith
              (slideOutHorizontally(tween(230)) { it / 3 } + fadeOut(tween(180)))
          }
        },
        label = "settings_phone_nav",
      ) { (sectionId, subDepth, _) ->
        val section = if (sectionId != null && sectionId == uiState.phoneActiveSectionId) {
          coordinator.currentPhoneSection()
        } else {
          null
        }
        val subScreen = if (section != null && subDepth > 0) uiState.phoneSubScreens.getOrNull(subDepth - 1) else null
        if (section == null) {
          SettingsListContent(
            coordinator = coordinator,
            uiState = uiState,
          )
        } else if (subScreen != null) {
          Box(modifier = Modifier.fillMaxSize().navigationBarsPadding()) {
            subScreen.content?.invoke()
          }
        } else {
          val hostScope = remember(section.id, regVersion, visitEpoch, uiState.resolvedLanguage, effectiveReducedMotion) {
            object : SettingsSectionHostScope {
              override val sectionId: String = section.id
              override val resolvedLanguage: ResolvedLanguage = uiState.resolvedLanguage
              override val effectiveReducedMotion: Boolean = effectiveReducedMotion
              override fun pushSubScreen(entry: SettingsSubScreenEntry) {
                coordinator.pushPhoneSubScreen(
                  entry = entry,
                  expectedSectionId = section.id,
                  expectedRegistrationVersion = regVersion,
                  expectedVisitEpoch = visitEpoch,
                )
              }
              override fun popSubScreen(): Boolean = coordinator.popPhoneSubScreen(
                expectedSectionId = section.id,
                expectedRegistrationVersion = regVersion,
                expectedVisitEpoch = visitEpoch,
              )
            }
          }
          Box(modifier = Modifier.fillMaxSize().navigationBarsPadding()) {
            section.phoneContent?.invoke(hostScope)
          }
        }
      }
    }
  }

  uiState.activeChoicePopup?.let { kind ->
    SettingsChoiceDialog(
      kind = kind,
      uiState = uiState,
      strings = strings,
      onSelectColorMode = { coordinator.setColorMode(it, expectedVisitEpoch = visitEpoch) },
      onSelectFontScale = { coordinator.setFontScale(it, expectedVisitEpoch = visitEpoch) },
      onSelectLanguage = { coordinator.setLanguage(it, expectedVisitEpoch = visitEpoch) },
      onDismiss = { coordinator.dismissChoicePopup() },
    )
  }
}

/**
 * Split-pane right-side host for an injected Settings section.
 * Never triggers phone full-screen navigation and preserves the left pane's selection.
 */
@Composable
fun SettingsSplitPaneScreen(
  coordinator: SettingsCoordinator,
  onReturnToMenu: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val uiState by coordinator.state.collectAsState()
  val effectiveReducedMotion = rememberEffectiveReducedMotion(uiState.appLightMotionRequest)
  val strings = remember(uiState.resolvedLanguage) {
    SettingsStrings.forLanguage(uiState.resolvedLanguage)
  }

  val regVersion = uiState.registry.registrationVersion
  val visitEpoch = uiState.visitEpoch

  val activeSection = remember(uiState.splitActiveSectionId, uiState.registry, uiState.visitEpoch, uiState.ownerEpoch) {
    coordinator.currentSplitSection()
  }
  val activeSubScreen = if (activeSection != null) uiState.splitSubScreens.lastOrNull() else null

  val handleBack: () -> Unit = {
    when (coordinator.navigateBackSplit(expectedVisitEpoch = visitEpoch)) {
      SettingsBackOutcome.ReturnedToSplitMenu -> onReturnToMenu()
      else -> Unit
    }
  }

  BackHandler(enabled = activeSection != null, onBack = handleBack)

  if (activeSection == null) return

  Surface(
    modifier = modifier.fillMaxSize(),
    color = MaterialTheme.colorScheme.background,
  ) {
    Column(modifier = Modifier.fillMaxSize()) {
      SettingsTopBar(
        title = activeSubScreen?.title?.invoke(uiState.resolvedLanguage)
          ?: activeSection.title(uiState.resolvedLanguage),
        leadingIsMenu = activeSubScreen == null,
        leadingContentDescription = if (activeSubScreen != null) strings.backLabel else strings.menuLabel,
        onLeadingClick = handleBack,
        isSaving = uiState.isSavingAny,
        savingLabel = strings.savingStatus,
      )

      Box(modifier = Modifier.weight(1f).fillMaxWidth().navigationBarsPadding()) {
        if (activeSubScreen != null) {
          activeSubScreen.content?.invoke()
        } else {
          val hostScope = remember(activeSection.id, regVersion, visitEpoch, uiState.resolvedLanguage, effectiveReducedMotion) {
            object : SettingsSectionHostScope {
              override val sectionId: String = activeSection.id
              override val resolvedLanguage: ResolvedLanguage = uiState.resolvedLanguage
              override val effectiveReducedMotion: Boolean = effectiveReducedMotion
              override fun pushSubScreen(entry: SettingsSubScreenEntry) {
                coordinator.pushSplitSubScreen(
                  entry = entry,
                  expectedSectionId = activeSection.id,
                  expectedRegistrationVersion = regVersion,
                  expectedVisitEpoch = visitEpoch,
                )
              }
              override fun popSubScreen(): Boolean = coordinator.popSplitSubScreen(
                expectedSectionId = activeSection.id,
                expectedRegistrationVersion = regVersion,
                expectedVisitEpoch = visitEpoch,
              )
            }
          }
          activeSection.splitContent?.invoke(hostScope)
        }
      }
    }
  }
}

@Composable
private fun SettingsTopBar(
  title: String,
  leadingIsMenu: Boolean,
  leadingContentDescription: String,
  onLeadingClick: () -> Unit,
  isSaving: Boolean,
  savingLabel: String,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .statusBarsPadding()
      .padding(horizontal = 12.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Surface(
      shape = CircleShape,
      color = MaterialTheme.colorScheme.surfaceVariant,
      modifier = Modifier.size(40.dp),
    ) {
      IconButton(onClick = onLeadingClick) {
        Icon(
          imageVector = if (leadingIsMenu) Icons.Rounded.Menu else Icons.AutoMirrored.Rounded.ArrowBack,
          contentDescription = leadingContentDescription,
          tint = MaterialTheme.colorScheme.onSurface,
        )
      }
    }
    Text(
      text = title,
      style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier
        .weight(1f)
        .padding(horizontal = 12.dp)
        .semantics { heading() },
    )
    if (isSaving) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
          .padding(end = 4.dp)
          .semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = savingLabel
          },
      ) {
        CircularProgressIndicator(
          modifier = Modifier.size(16.dp),
          strokeWidth = 2.dp,
          color = MaterialTheme.colorScheme.primary,
        )
        Spacer(modifier = Modifier.width(6.dp))
        Text(
          text = savingLabel,
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
        )
      }
    }
  }
}

@Composable
private fun SettingsListContent(
  coordinator: SettingsCoordinator,
  uiState: SettingsUiState,
) {
  val extrasState = coordinator.extrasController?.state?.collectAsState()?.value
  val projected = remember(uiState, extrasState) { coordinator.projectList(uiState) }
  val strings = projected.strings
  val listState = rememberLazyListState(
    initialFirstVisibleItemIndex = uiState.listViewState.firstVisibleItemIndex,
    initialFirstVisibleItemScrollOffset = uiState.listViewState.firstVisibleItemScrollOffset,
  )

  LaunchedEffect(listState) {
    snapshotFlow {
      listState.firstVisibleItemIndex to listState.firstVisibleItemScrollOffset
    }
      .distinctUntilChanged()
      .collect { (index, offset) ->
        coordinator.updateListScrollPosition(index, offset)
      }
  }

  Column(
    modifier = Modifier
      .fillMaxSize()
      .imePadding(),
  ) {
    LazyColumn(
      state = listState,
      modifier = Modifier.weight(1f).fillMaxWidth(),
      contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
      // Load error or non-read-only unavailable owner status banner.
      // Read-only reason is shown concisely once next to the locked display group rather than as a screen banner.
      if (uiState.loadError != null) {
        item(key = "load_error") {
          SettingsErrorBanner(
            message = strings.loadFailed,
            retryLabel = strings.retryAction,
            onRetry = { coordinator.loadDisplaySettings() },
          )
        }
      } else if (
        uiState.ownerResolution is DisplayOwnerResolution.Unavailable &&
        uiState.ownerResolution.reason != DisplayOwnerUnavailableReason.INSUFFICIENT_ACCESS
      ) {
        item(key = "owner_unavailable") {
          SettingsInfoBanner(
            message = strings.unavailableReasonMessage(uiState.ownerResolution.reason),
          )
        }
      }

      // Console management card
      projected.consoleCard?.let { card ->
        item(key = "console_card") {
          ConsoleCardRow(
            card = card,
            contentDescription = strings.consoleCardContentDescription,
            onClick = {
              coordinator.openConsoleManager(
                expectedRegistrationVersion = uiState.registry.registrationVersion,
                expectedVisitEpoch = uiState.visitEpoch,
              )
            },
          )
        }
      }

      // Settings groups
      projected.groups.forEach { group ->
        item(key = "group_${group.key}") {
          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Surface(
              shape = RoundedCornerShape(16.dp),
              color = MaterialTheme.colorScheme.surface,
              border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
              Column(modifier = Modifier.fillMaxWidth()) {
                group.rows.forEachIndexed { index, row ->
                  if (index > 0) {
                    HorizontalDivider(
                      color = MaterialTheme.colorScheme.outlineVariant,
                      modifier = Modifier.padding(start = 52.dp),
                    )
                  }
                  SettingsRowItem(
                    row = row,
                    strings = strings,
                    onOpenChoice = { kind ->
                      coordinator.updateFocusedRowId(row.id)
                      coordinator.openChoicePopup(kind, expectedVisitEpoch = uiState.visitEpoch)
                    },
                    onToggleLightMotion = { next ->
                      coordinator.updateFocusedRowId(row.id)
                      coordinator.setLightMotion(next, expectedVisitEpoch = uiState.visitEpoch)
                    },
                    onRetryField = { field ->
                      coordinator.retryField(field, expectedVisitEpoch = uiState.visitEpoch)
                    },
                    onOpenSection = { sectionId ->
                      coordinator.updateFocusedRowId(sectionId)
                      coordinator.openSettingsSection(
                        sectionId = sectionId,
                        openedFromList = true,
                        expectedRegistrationVersion = uiState.registry.registrationVersion,
                        expectedVisitEpoch = uiState.visitEpoch,
                      )
                    },
                    onTriggerAction = { actionId ->
                      coordinator.updateFocusedRowId(actionId)
                      coordinator.triggerActionRow(
                        actionId = actionId,
                        expectedRegistrationVersion = uiState.registry.registrationVersion,
                        expectedVisitEpoch = uiState.visitEpoch,
                      )
                    },
                  )
                }
              }
            }
            group.note?.let { note ->
              Text(
                text = note,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 8.dp),
              )
            }
          }
        }
      }

      if (!projected.hasAnyResult) {
        item(key = "search_empty") {
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .padding(vertical = 32.dp, horizontal = 16.dp)
              .semantics { liveRegion = LiveRegionMode.Polite },
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = strings.searchEmpty,
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }

    SettingsSearchDock(
      query = uiState.listViewState.searchQuery,
      placeholder = strings.searchPlaceholder,
      searchContentDescription = strings.searchContentDescription,
      clearLabel = strings.searchClearLabel,
      onQueryChange = { coordinator.updateSearchQuery(it) },
      onClear = { coordinator.clearSearchQuery() },
    )
  }
}

@Composable
private fun ConsoleCardRow(
  card: ProjectedConsoleCard,
  contentDescription: String,
  onClick: () -> Unit,
) {
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    modifier = Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(16.dp))
      .clickable(
        enabled = card.canOpenManager,
        role = Role.Button,
        onClickLabel = contentDescription,
        onClick = onClick,
      ),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Box(
        modifier = Modifier
          .size(36.dp)
          .clip(CircleShape)
          .background(MaterialTheme.colorScheme.primaryContainer),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = card.summary.monogram,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
          color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
      }
      Spacer(modifier = Modifier.width(12.dp))
      Column(modifier = Modifier.weight(1f)) {
        Text(
          text = card.summary.name,
          style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        card.summary.detail?.takeIf { it.isNotBlank() }?.let { detail ->
          Text(
            text = detail,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      Spacer(modifier = Modifier.width(8.dp))
      Surface(
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.secondaryContainer,
      ) {
        Text(
          text = card.statusText,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSecondaryContainer,
          modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
          maxLines = 1,
        )
      }
      if (card.canOpenManager) {
        Spacer(modifier = Modifier.width(4.dp))
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

@Composable
private fun SettingsRowItem(
  row: ProjectedSettingsRow,
  strings: SettingsStrings,
  onOpenChoice: (SettingsChoicePopupKind) -> Unit,
  onToggleLightMotion: (Boolean) -> Unit,
  onRetryField: (DisplaySettingsField) -> Unit,
  onOpenSection: (String) -> Unit,
  onTriggerAction: (String) -> Unit,
) {
  when (row) {
    is ProjectedSettingsRow.ChoiceRow -> {
      val stackValue = androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.5f
      Column(modifier = Modifier.fillMaxWidth()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = row.enabled && !row.busy, role = Role.Button) {
              onOpenChoice(row.popupKind)
            }
            .alpha(if (row.enabled) 1f else 0.55f)
            .padding(horizontal = 14.dp, vertical = 14.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Icon(
            imageVector = settingsIconVector(row.icon),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
          )
          Spacer(modifier = Modifier.width(14.dp))
          if (stackValue) {
            Column(modifier = Modifier.weight(1f)) {
              Text(
                text = row.title,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
              )
              if (!row.busy && row.valueText != null) {
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                  text = row.valueText,
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            if (row.busy) {
              CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
              )
            }
          } else {
            Text(
              text = row.title,
              style = MaterialTheme.typography.bodyLarge,
              color = MaterialTheme.colorScheme.onSurface,
              modifier = Modifier.weight(1f),
            )
            if (row.busy) {
              CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
              )
            } else if (row.valueText != null) {
              Text(
                text = row.valueText,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
          Spacer(modifier = Modifier.width(4.dp))
          Icon(
            imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }
        if (row.errorText != null) {
          FieldErrorInlineBar(
            message = row.errorText,
            retryLabel = strings.retryAction,
            canRetry = row.canRetry,
            onRetry = { onRetryField(DisplaySettingsField.LANGUAGE) },
          )
        }
      }
    }

    is ProjectedSettingsRow.ToggleRow -> {
      Column(modifier = Modifier.fillMaxWidth()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .alpha(if (row.enabled) 1f else 0.55f)
            .padding(horizontal = 14.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Icon(
            imageVector = settingsIconVector(row.icon),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
          )
          Spacer(modifier = Modifier.width(14.dp))
          Column(modifier = Modifier.weight(1f)) {
            Text(
              text = row.title,
              style = MaterialTheme.typography.bodyLarge,
              color = MaterialTheme.colorScheme.onSurface,
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
              text = row.hint,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          Spacer(modifier = Modifier.width(12.dp))
          val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
          Switch(
            checked = row.checked,
            enabled = row.enabled && !row.busy,
            onCheckedChange = onToggleLightMotion,
            colors = SwitchDefaults.colors(
              checkedThumbColor = androidx.compose.ui.graphics.Color.White,
              checkedTrackColor = tokens.settingsAccent,
              checkedBorderColor = tokens.settingsAccent,
              uncheckedThumbColor = tokens.switchOffKnob,
              uncheckedTrackColor = tokens.switchOffTrack,
              uncheckedBorderColor = tokens.switchOffRim,
            ),
            modifier = Modifier.semantics {
              contentDescription = "${row.title} ${if (row.checked) strings.toggleOn else strings.toggleOff}"
            },
          )
        }
        if (row.errorText != null) {
          FieldErrorInlineBar(
            message = row.errorText,
            retryLabel = strings.retryAction,
            canRetry = row.canRetry,
            onRetry = { onRetryField(DisplaySettingsField.LIGHT_MOTION) },
          )
        }
      }
    }

    is ProjectedSettingsRow.SectionRow -> {
      val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clickable(role = Role.Button) { onOpenSection(row.id) }
          .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box {
          Icon(
            imageVector = settingsIconVector(row.icon),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
          )
          if (row.showDot) {
            Box(
              modifier = Modifier
                .size(7.dp)
                .align(Alignment.TopEnd)
                .clip(CircleShape)
                .background(tokens.settingsAccent),
            )
          }
        }
        Spacer(modifier = Modifier.width(14.dp))
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = row.title,
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurface,
          )
          if (!row.valueInline && !row.summaryText.isNullOrBlank()) {
            Text(
              text = row.summaryText,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        val trailing = row.trailingText ?: if (row.valueInline) row.summaryText else null
        if (!trailing.isNullOrBlank()) {
          Spacer(modifier = Modifier.width(8.dp))
          Text(
            text = trailing,
            style = MaterialTheme.typography.bodyMedium,
            color = if (row.trailingFailed) {
              MaterialTheme.colorScheme.error
            } else {
              MaterialTheme.colorScheme.onSurfaceVariant
            },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Spacer(modifier = Modifier.width(4.dp))
        }
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(18.dp),
        )
      }
    }

    is ProjectedSettingsRow.ActionRow -> {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clickable(role = Role.Button) { onTriggerAction(row.id) }
          .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box {
          Icon(
            imageVector = settingsIconVector(row.icon),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
          )
          if (row.showDot) {
            Box(
              modifier = Modifier
                .size(7.dp)
                .align(Alignment.TopEnd)
                .clip(CircleShape)
                .background(MaterialTheme.colorScheme.error),
            )
          }
        }
        Spacer(modifier = Modifier.width(14.dp))
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = row.title,
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurface,
          )
          if (!row.valueInline && !row.valueText.isNullOrBlank()) {
            Text(
              text = row.valueText,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        val trailing = row.trailingText ?: if (row.valueInline) row.valueText else null
        if (!trailing.isNullOrBlank()) {
          Text(
            text = trailing,
            style = MaterialTheme.typography.bodyMedium,
            color = if (row.trailingFailed) {
              MaterialTheme.colorScheme.error
            } else {
              MaterialTheme.colorScheme.onSurfaceVariant
            },
          )
          Spacer(modifier = Modifier.width(4.dp))
        }
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

@Composable
private fun SettingsSearchDock(
  query: String,
  placeholder: String,
  searchContentDescription: String,
  clearLabel: String,
  onQueryChange: (String) -> Unit,
  onClear: () -> Unit,
) {
  Surface(
    color = MaterialTheme.colorScheme.background,
    modifier = Modifier
      .fillMaxWidth()
      .navigationBarsPadding()
      .padding(horizontal = 16.dp, vertical = 10.dp),
  ) {
    Surface(
      shape = RoundedCornerShape(999.dp),
      color = MaterialTheme.colorScheme.surfaceVariant,
      border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
      modifier = Modifier.fillMaxWidth(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          imageVector = Icons.Rounded.Search,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(18.dp),
        )
        Spacer(modifier = Modifier.width(10.dp))
        Box(modifier = Modifier.weight(1f)) {
          if (query.isEmpty()) {
            Text(
              text = placeholder,
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          BasicTextField(
            value = query,
            onValueChange = onQueryChange,
            singleLine = true,
            textStyle = MaterialTheme.typography.bodyMedium.copy(
              color = MaterialTheme.colorScheme.onSurface,
            ),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            modifier = Modifier
              .fillMaxWidth()
              .semantics { contentDescription = searchContentDescription },
          )
        }
        if (query.isNotEmpty()) {
          Spacer(modifier = Modifier.width(6.dp))
          IconButton(
            onClick = onClear,
            modifier = Modifier.size(28.dp),
          ) {
            Icon(
              imageVector = Icons.Rounded.Close,
              contentDescription = clearLabel,
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.size(16.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun SettingsChoiceDialog(
  kind: SettingsChoicePopupKind,
  uiState: SettingsUiState,
  strings: SettingsStrings,
  onSelectColorMode: (DeviceColorMode) -> Unit,
  onSelectFontScale: (DeviceFontScale) -> Unit,
  onSelectLanguage: (DisplayLanguagePreference) -> Unit,
  onDismiss: () -> Unit,
) {
  val title = when (kind) {
    SettingsChoicePopupKind.COLOR_MODE -> strings.colorModeTitle
    SettingsChoicePopupKind.FONT_SCALE -> strings.fontScaleTitle
    SettingsChoicePopupKind.LANGUAGE -> strings.languageTitle
  }

  AlertDialog(
    onDismissRequest = onDismiss,
    title = {
      Text(
        text = title,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
      )
    },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        when (kind) {
          SettingsChoicePopupKind.COLOR_MODE -> {
            val options = listOf(
              Triple(DeviceColorMode.SYSTEM, strings.colorSystem, strings.colorSystemSub),
              Triple(DeviceColorMode.LIGHT, strings.colorLight, null),
              Triple(DeviceColorMode.DARK, strings.colorDark, null),
            )
            options.forEach { (mode, label, subtitle) ->
              val isSelected = uiState.deviceAppearance.colorMode == mode
              ChoiceOptionRow(
                label = label,
                subtitle = subtitle,
                icon = when (mode) {
                  DeviceColorMode.SYSTEM -> Icons.Rounded.PhoneAndroid
                  DeviceColorMode.LIGHT -> Icons.Rounded.LightMode
                  DeviceColorMode.DARK -> Icons.Rounded.DarkMode
                },
                previewFontSp = null,
                isSelected = isSelected,
                selectedLabel = strings.selectedState,
                onClick = { onSelectColorMode(mode) },
              )
            }
          }

          SettingsChoicePopupKind.FONT_SCALE -> {
            DeviceFontScale.entries.forEach { scale ->
              val isSelected = uiState.deviceAppearance.fontScale == scale
              ChoiceOptionRow(
                label = strings.fontScaleLabel(scale),
                subtitle = null,
                icon = null,
                previewFontSp = scale.previewSp,
                isSelected = isSelected,
                selectedLabel = strings.selectedState,
                onClick = { onSelectFontScale(scale) },
              )
            }
          }

          SettingsChoicePopupKind.LANGUAGE -> {
            val resolvedForAuto = resolveDisplayLanguage(
              DisplayLanguagePreference.AUTO,
              uiState.deviceLocaleTag,
            )
            val currentPref = uiState.serverDisplaySettings?.language
            val options = listOf(
              Triple(
                DisplayLanguagePreference.AUTO,
                strings.languageAuto,
                strings.autoOptionSubtitle(resolvedForAuto),
              ),
              Triple(DisplayLanguagePreference.EN, strings.languageEnglish, null),
              Triple(DisplayLanguagePreference.KO, strings.languageKorean, null),
            )
            options.forEach { (pref, label, subtitle) ->
              val isSelected = currentPref == pref
              ChoiceOptionRow(
                label = label,
                subtitle = subtitle,
                icon = null,
                previewFontSp = null,
                isSelected = isSelected,
                selectedLabel = strings.selectedState,
                onClick = { onSelectLanguage(pref) },
              )
            }
          }
        }
      }
    },
    confirmButton = {
      TextButton(onClick = onDismiss) {
        Text(text = strings.cancelAction)
      }
    },
  )
}

@Composable
private fun ChoiceOptionRow(
  label: String,
  subtitle: String?,
  icon: ImageVector?,
  previewFontSp: Float?,
  isSelected: Boolean,
  selectedLabel: String,
  onClick: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(12.dp))
      .clickable(role = Role.RadioButton, onClick = onClick)
      .semantics {
        selected = isSelected
        if (isSelected) {
          contentDescription = "$label, $selectedLabel"
        }
      }
      .padding(horizontal = 10.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    if (icon != null) {
      Icon(
        imageVector = icon,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(18.dp),
      )
      Spacer(modifier = Modifier.width(10.dp))
    }
    Column(modifier = Modifier.weight(1f)) {
      Text(
        text = label,
        style = if (previewFontSp != null) {
          MaterialTheme.typography.bodyLarge.copy(fontSize = previewFontSp.sp)
        } else {
          MaterialTheme.typography.bodyLarge
        },
        color = MaterialTheme.colorScheme.onSurface,
      )
      if (subtitle != null) {
        Text(
          text = subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
    if (isSelected) {
      Icon(
        imageVector = Icons.Rounded.Check,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.primary,
        modifier = Modifier.size(18.dp),
      )
    }
  }
}

@Composable
private fun SettingsErrorBanner(
  message: String,
  retryLabel: String,
  onRetry: () -> Unit,
) {
  Surface(
    shape = RoundedCornerShape(12.dp),
    color = MaterialTheme.colorScheme.errorContainer,
    modifier = Modifier
      .fillMaxWidth()
      .semantics { liveRegion = LiveRegionMode.Polite },
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.weight(1f),
      )
      TextButton(onClick = onRetry) {
        Text(text = retryLabel, color = MaterialTheme.colorScheme.error)
      }
    }
  }
}

@Composable
private fun FieldErrorInlineBar(
  message: String,
  retryLabel: String,
  canRetry: Boolean,
  onRetry: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 48.dp, end = 12.dp, bottom = 10.dp)
      .semantics { liveRegion = LiveRegionMode.Polite },
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = message,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.error,
      modifier = Modifier.weight(1f),
    )
    if (canRetry) {
      TextButton(onClick = onRetry) {
        Text(text = retryLabel, color = MaterialTheme.colorScheme.error)
      }
    }
  }
}

@Composable
private fun SettingsInfoBanner(message: String) {
  Surface(
    shape = RoundedCornerShape(12.dp),
    color = MaterialTheme.colorScheme.surfaceVariant,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Text(
      text = message,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
    )
  }
}

private fun settingsIconVector(icon: SettingsRowIcon): ImageVector = when (icon) {
  SettingsRowIcon.MOON -> Icons.Rounded.DarkMode
  SettingsRowIcon.TEXT -> Icons.Rounded.FormatSize
  SettingsRowIcon.GLOBE -> Icons.Rounded.Language
  SettingsRowIcon.SPARK -> Icons.Rounded.AutoAwesome
  SettingsRowIcon.GATE -> Icons.Rounded.Hub
  SettingsRowIcon.CHAT -> Icons.Rounded.Forum
  SettingsRowIcon.CHART -> Icons.Rounded.BarChart
  SettingsRowIcon.HARNESS -> Icons.Rounded.Tune
  SettingsRowIcon.REMOTE -> Icons.Rounded.SettingsEthernet
  SettingsRowIcon.FLASK -> Icons.Rounded.Science
  SettingsRowIcon.INFO -> Icons.Rounded.Info
  SettingsRowIcon.HELP -> Icons.AutoMirrored.Rounded.HelpOutline
  SettingsRowIcon.PLUGINS -> Icons.Rounded.Extension
  SettingsRowIcon.MODELS -> Icons.Rounded.Hub
}
