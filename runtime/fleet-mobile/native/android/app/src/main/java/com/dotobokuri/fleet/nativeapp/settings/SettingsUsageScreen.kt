package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

private val TLS_FAILURE = Regex("^Certificate verification failed \\(([A-Za-z0-9_]+)\\)$")

@Composable
internal fun SettingsUsageDetailContent(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
  onOpenProviders: () -> Unit,
) {
  val state by controller.state.collectAsState()
  val now = rememberClock(30_000L)
  var showLegend by remember { mutableStateOf(false) }
  val refreshing = state.quotaLoading || state.antigravityRefreshing

  WatchConsoleExtras(controller, state.sessionEpoch)

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Text(
        text = if (refreshing) strings.usageRefreshing else updatedLabel(state, now, strings.detail).orEmpty(),
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.weight(1f).padding(start = 4.dp),
      )
      IconButton(onClick = { showLegend = true }) {
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.HelpOutline,
          contentDescription = strings.detail.legendAction,
          modifier = Modifier.size(20.dp),
        )
      }
      RefreshIconButton(strings.usageRefresh, busy = refreshing, enabled = !state.quotaBusy, onClick = controller::refreshUsage)
    }

    if (state.isReadOnlySession) ExtrasNotice(strings.readOnlyHint)

    // The raw error is a code or an HTTP status. A person only needs to know the read failed.
    if (state.quotaError != null) {
      ExtrasErrorBanner(
        message = strings.usageUnavailable,
        retryLabel = strings.retryAction,
        onRetry = controller::refreshUsage,
        retryEnabled = !state.quotaBusy,
      )
    }

    val summary = state.quotaSummary
    if (summary != null) {
      summary.providers.forEach { stored ->
        val provider = SettingsQuotaRules.displayed(stored)
        val accountProvider = SettingsAccountProvider.entries.firstOrNull { it.wireId == provider.id }
        val accounts = summary.accounts(provider.id)
        if (accountProvider != null && accounts != null && accounts.rows.isNotEmpty()) {
          AccountUsageBlock(accountProvider, accounts, state, now, strings, controller, onOpenProviders)
        } else {
          ProviderUsageBlock(provider, state, now, strings, controller, onOpenProviders)
        }
      }
    } else if (state.quotaError == null) {
      ExtrasCard {
        BodyText(if (state.quotaLoading) strings.usageLoading else strings.usageUnavailable)
      }
    }
  }

  if (showLegend) UsageLegendSheet(strings, onDismiss = { showLegend = false })
}

private fun updatedLabel(state: SettingsConsoleExtrasState, now: Long, detail: SettingsDetailStrings): String? {
  fun minutesSince(at: Long) = ((now - at) / 60_000L).coerceAtLeast(0L)
  state.quotaSummary?.fetchedAt?.let { return detail.updatedAgo(minutesSince(it)) }
  return state.quotaCheckedAt.takeIf { it > 0L }?.let { detail.checkedAgo(minutesSince(it)) }
}

@Composable
private fun BlockHeader(name: String, plan: String?, trailing: @Composable () -> Unit = {}) {
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = name,
      style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    if (!plan.isNullOrBlank()) InfoPill(SettingsQuotaRules.displayPlan(name, plan))
    Spacer(modifier = Modifier.weight(1f))
    trailing()
  }
}

/** The account in use first. The other accounts stay folded until a person asks for them. */
@Composable
private fun AccountUsageBlock(
  provider: SettingsAccountProvider,
  accounts: SettingsProviderAccounts,
  state: SettingsConsoleExtrasState,
  now: Long,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
  onOpenProviders: () -> Unit,
) {
  val detail = strings.detail
  val selected = accounts.selected
  val folds = remember { mutableStateMapOf<String, Boolean>() }
  val expanded = folds[provider.wireId] ?: (selected == null || selected.needsLogin)

  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    BlockHeader(strings.providerDisplayName(provider.wireId), selected?.quota?.plan) {
      Row(
        modifier = Modifier
          .defaultMinSize(minHeight = 48.dp)
          .clip(CircleShape)
          .clickable(
            role = Role.Button,
            onClickLabel = if (expanded) detail.accountsHide else detail.accountsShow,
          ) { folds[provider.wireId] = !expanded }
          .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = detail.accountsCount(accounts.rows.size),
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Icon(
          imageVector = if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(18.dp),
        )
      }
    }

    ExtrasCard {
      if (selected != null) {
        AccountUsage(provider, selected, accounts, state, now, strings, controller, onOpenProviders)
      } else {
        BodyText(detail.accountsNone)
      }

      if (provider == SettingsAccountProvider.CLAUDE) {
        val allowed = state.claudeUsageAllowed
        if (allowed != null) {
          RowDivider()
          ClaudeUsageSwitch(
            allowed = allowed,
            enabled = state.canWriteSession && !state.quotaBusy,
            strings = strings,
            onChange = controller::setClaudeUsageAllowed,
          )
        }
      }

      if (expanded) {
        accounts.rows.filter { it.id != accounts.selectedId }.forEach { row ->
          RowDivider()
          AccountUsage(provider, row, accounts, state, now, strings, controller, onOpenProviders)
        }
        if (accounts.rows.size > 1) {
          RowDivider()
          BodyText(detail.accountsScope, small = true)
        }
      }
    }

    state.accountSelectError(provider)?.let { ExtrasNotice(strings.codexSelectErrorMessage(it), NoticeTone.ERROR) }
    if (provider == SettingsAccountProvider.CLAUDE) {
      state.claudeUsageError?.let {
        ExtrasNotice(detail.claudeUsageError(it, strings.usageAccountsChanged), NoticeTone.ERROR)
      }
    }
  }
}

@Composable
private fun AccountUsage(
  provider: SettingsAccountProvider,
  row: SettingsAccountRow,
  accounts: SettingsProviderAccounts,
  state: SettingsConsoleExtrasState,
  now: Long,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
  onOpenProviders: () -> Unit,
) {
  val selected = row.id == accounts.selectedId
  Column(modifier = Modifier.fillMaxWidth().padding(bottom = 4.dp)) {
    Row(
      modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).padding(horizontal = 16.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = row.displayName(accounts.rows, strings),
        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.weight(1f),
      )
      if (selected || (!row.needsLogin && state.canWriteSession)) {
        AccountChoice(
          selected = selected,
          selecting = state.selectingAccountId(provider) == row.id,
          enabled = !state.quotaBusy,
          strings = strings,
          onSelect = { controller.selectAccount(provider, row.id) },
        )
      }
    }
    when {
      row.quota.hasReadableWindows -> QuotaReadings(row.quota, now, strings, divided = false)
      row.refreshing -> BodyText(strings.detail.accountsRefreshing)
      else -> StatusText(row.quota, row.needsLogin, state, strings, onOpenProviders)
    }
  }
}

@Composable
internal fun ClaudeUsageSwitch(allowed: Boolean, enabled: Boolean, strings: SettingsStrings, onChange: (Boolean) -> Unit) {
  val tokens = LocalFleetTokens.current
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text(
      text = strings.detail.claudeUsageLabel,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    Switch(
      checked = allowed,
      enabled = enabled,
      onCheckedChange = onChange,
      colors = SwitchDefaults.colors(
        checkedThumbColor = Color.White,
        checkedTrackColor = tokens.settingsAccent,
        checkedBorderColor = tokens.settingsAccent,
        uncheckedThumbColor = tokens.switchOffKnob,
        uncheckedTrackColor = tokens.switchOffTrack,
        uncheckedBorderColor = tokens.switchOffRim,
      ),
      modifier = Modifier.semantics { stateDescription = if (allowed) strings.toggleOn else strings.toggleOff },
    )
  }
}

@Composable
private fun ProviderUsageBlock(
  provider: SettingsQuotaProvider,
  state: SettingsConsoleExtrasState,
  now: Long,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
  onOpenProviders: () -> Unit,
) {
  val detail = strings.detail
  val spend = provider.spend.takeIf { provider.id == "anthropic" && provider.hasReadableWindows }
  var editingBudget by rememberSaveable(provider.id) { mutableStateOf(false) }

  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    BlockHeader(strings.providerDisplayName(provider.id), provider.plan) {
      if (spend != null && state.canWriteSession && !editingBudget) {
        TextButton(onClick = { editingBudget = true }) { Text(detail.budgetSet) }
      }
    }
    ExtrasCard {
      if (spend != null) {
        SpendMeter(spend, strings)
        if (editingBudget) {
          RowDivider()
          BudgetForm(
            budget = spend.budget,
            state = state,
            strings = strings,
            controller = controller,
            onClose = {
              controller.clearBudgetError()
              editingBudget = false
            },
          )
        }
      }
      if (provider.hasReadableWindows) {
        QuotaReadings(provider, now, strings, divided = spend != null)
      } else {
        val needsLogin = provider.status in setOf("signed_out", "expired") ||
          (provider.status == "not_connected" && provider.id != "antigravity")
        StatusText(provider, needsLogin, state, strings, onOpenProviders)
      }
    }
    provider.blockReason?.let(detail::block)?.let { ExtrasNotice(it, NoticeTone.ERROR) }
  }
}

@Composable
private fun SpendMeter(spend: SettingsQuotaSpend, strings: SettingsStrings) {
  val language = strings.language
  val budget = spend.budget
  val label = strings.detail.spend(
    spent = SettingsQuotaRules.formatUsd(language, spend.spent),
    budget = budget?.let { SettingsQuotaRules.formatUsd(language, it) },
  )
  val left = budget?.toBigDecimalOrNull()?.let { limit -> spend.spent.toBigDecimalOrNull()?.let { limit - it } }
  val leftText = left?.let {
    val amount = SettingsQuotaRules.formatUsd(language, it.abs().toPlainString())
    if (it.signum() < 0) strings.detail.budgetOver(amount) else strings.detail.budgetLeft(amount)
  }
  UsageMeter(
    label = label,
    usedPercent = spend.usedPercent,
    showUnknown = false,
    severity = SettingsQuotaRules.severityOf(spend.usedPercent),
    caption = leftText,
    captionDanger = left != null && left.signum() < 0,
    strings = strings,
  )
}

@Composable
private fun BudgetForm(
  budget: String?,
  state: SettingsConsoleExtrasState,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
  onClose: () -> Unit,
) {
  val detail = strings.detail
  var draft by rememberSaveable { mutableStateOf(budget.orEmpty()) }
  val save = { controller.saveBudget(draft, onSaved = onClose) }
  val bringIntoViewRequester = remember { BringIntoViewRequester() }
  val scope = rememberCoroutineScope()
  val imeBottom = WindowInsets.ime.getBottom(LocalDensity.current)

  // Keep the save/cancel action row visible above the soft keyboard whenever the form opens or IME grows.
  LaunchedEffect(imeBottom) {
    bringIntoViewRequester.bringIntoView()
  }

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .bringIntoViewRequester(bringIntoViewRequester)
      .padding(16.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    OutlinedTextField(
      value = draft,
      onValueChange = {
        draft = it
        controller.clearBudgetError()
      },
      label = { Text(detail.budgetLabel) },
      placeholder = { Text("20") },
      prefix = { Text("$") },
      singleLine = true,
      enabled = !state.budgetSaving,
      isError = state.budgetError != null,
      supportingText = { Text(state.budgetError?.let(detail::budgetError) ?: detail.budgetResetNote) },
      keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Done),
      keyboardActions = KeyboardActions(onDone = { save() }),
      modifier = Modifier
        .fillMaxWidth()
        .onFocusChanged { focusState ->
          if (focusState.isFocused) {
            scope.launch { bringIntoViewRequester.bringIntoView() }
          }
        },
    )
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (budget != null) {
        TextButton(onClick = { controller.removeBudget(onSaved = onClose) }, enabled = !state.quotaBusy) {
          Text(detail.budgetRemove, color = MaterialTheme.colorScheme.error)
        }
      }
      Spacer(modifier = Modifier.weight(1f))
      TextButton(onClick = onClose, enabled = !state.budgetSaving) { Text(strings.cancelAction) }
      Button(onClick = { save() }, enabled = !state.quotaBusy) {
        Text(if (state.budgetSaving) strings.savingStatus else detail.budgetSave)
      }
    }
  }
}

@Composable
private fun QuotaReadings(provider: SettingsQuotaProvider, now: Long, strings: SettingsStrings, divided: Boolean) {
  val detail = strings.detail
  provider.windows.forEachIndexed { index, window ->
    if (divided || index > 0) RowDivider()
    val resetsIn = window.resetsAt?.minus(now)?.takeIf { it > 0L }
    val exhausts = SettingsQuotaRules.liveProjectionAt(window, now)
      ?.let { detail.exhaustsIn(strings.usageCountdownText(it - now)) }
    val pace = SettingsQuotaRules.elevatedPace(window)?.let {
      detail.pace(NumberFormat.getNumberInstance(Locale.US).apply { maximumFractionDigits = 1 }.format(it))
    }
    UsageMeter(
      label = SettingsConsoleExtrasController.windowTitle(window, strings),
      usedPercent = window.usedPercent,
      showUnknown = true,
      severity = SettingsQuotaRules.severityOf(window),
      note = exhausts ?: pace,
      caption = resetsIn?.let { strings.usageResetIn(strings.usageCountdownText(it)) },
      elapsedFraction = SettingsQuotaRules.elapsedFraction(window),
      projected = SettingsQuotaRules.showsProjection(window, now),
      strings = strings,
    )
  }

  val balance = provider.creditBalance
  val credits = provider.credits
  if (balance != null || credits != null) {
    if (provider.windows.isNotEmpty()) RowDivider()
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      if (balance != null) {
        val amount = balance.balance
        Text(
          text = if (balance.unlimited || amount == null) {
            strings.usageUnlimitedCredits
          } else {
            strings.usageCreditBalance(formatCredits(amount))
          },
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurface,
        )
        if (balance.overageLimitReached) {
          Text(
            text = strings.usageOverageReached,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
      }
      if (credits != null) {
        Text(
          text = detail.resetCredits(credits.available),
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurface,
        )
        credits.nextExpiresAt?.minus(now)?.takeIf { it > 0L }?.let {
          Text(
            text = detail.resetCreditsExpiry(strings.usageCountdownText(it)),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }

  if (provider.status == "stale") {
    RowDivider()
    BodyText(strings.usageStale, small = true)
  }
}

private fun formatCredits(raw: String): String = raw.toBigDecimalOrNull()
  ?.let { NumberFormat.getNumberInstance(Locale.US).apply { maximumFractionDigits = 2 }.format(it) } ?: raw

@Composable
private fun UsageMeter(
  label: String,
  usedPercent: Double?,
  showUnknown: Boolean,
  severity: QuotaSeverity,
  strings: SettingsStrings,
  note: String? = null,
  caption: String? = null,
  captionDanger: Boolean = false,
  elapsedFraction: Float? = null,
  projected: Boolean = false,
) {
  val color = severityColor(severity)
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 10.dp)
      .semantics(mergeDescendants = true) {},
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = label,
        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.weight(1f),
      )
      if (usedPercent != null || showUnknown) {
        Text(
          text = usedPercent?.let { strings.usageUsedPercent(it.coerceAtLeast(0.0).roundToInt()) } ?: "–",
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = color,
        )
      }
    }
    if (usedPercent != null) {
      QuotaMeterBar(usedPercent, color, elapsedFraction = elapsedFraction, projected = projected)
    }
    if (note != null || caption != null) {
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(
          text = note.orEmpty(),
          style = MaterialTheme.typography.bodySmall,
          color = color,
          modifier = Modifier.weight(1f),
        )
        if (caption != null) {
          Text(
            text = caption,
            style = MaterialTheme.typography.bodySmall,
            color = if (captionDanger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

/** Says why there is no reading. A sign-in problem also links to the screen that solves it. */
@Composable
private fun StatusText(
  provider: SettingsQuotaProvider,
  needsLogin: Boolean,
  state: SettingsConsoleExtrasState,
  strings: SettingsStrings,
  onOpenProviders: () -> Unit,
) {
  BodyText(statusMessage(provider, needsLogin, state, strings))
  if (needsLogin && provider.id != "antigravity") {
    Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
      TextButton(onClick = onOpenProviders) { Text(strings.detail.openProviders) }
    }
  }
}

private fun statusMessage(
  provider: SettingsQuotaProvider,
  needsLogin: Boolean,
  state: SettingsConsoleExtrasState,
  strings: SettingsStrings,
): String {
  val detail = strings.detail
  if (provider.id == "antigravity") {
    if (state.antigravityRefreshing) return detail.antigravityLoading
    if (provider.status == "not_connected" || (provider.status == "ok" && provider.fetchedAt == null)) {
      return detail.antigravityUnqueried
    }
  }
  provider.message?.let(TLS_FAILURE::find)?.let {
    return detail.tlsFailed(strings.providerDisplayName(provider.id), it.groupValues[1])
  }
  return when (provider.status) {
    "not_connected" -> when (provider.id) {
      "claude" -> if (needsLogin) strings.usageSignedOut else detail.claudeUsageOff
      "anthropic" -> detail.anthropicSignedOut
      else -> strings.usageSignedOut
    }
    "signed_out" -> if (provider.id == "anthropic") detail.anthropicSignedOut else strings.usageSignedOut
    "expired" -> strings.usageExpired
    "no_subscription" -> strings.usageNoSubscription
    else -> strings.usageUnavailable
  }
}

@Composable
private fun BodyText(text: String, small: Boolean = false) {
  Text(
    text = text,
    style = if (small) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
  )
}

@Composable
private fun RowDivider() = HorizontalDivider(modifier = Modifier.padding(start = 16.dp))

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun UsageLegendSheet(strings: SettingsStrings, onDismiss: () -> Unit) {
  val detail = strings.detail
  val color = MaterialTheme.colorScheme.primary
  ModalBottomSheet(onDismissRequest = onDismiss) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 32.dp),
      verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
      Text(
        text = detail.legendAction,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
      )
      LegendRow(detail.legendFill) { QuotaMeterBar(55.0, color) }
      LegendRow(detail.legendElapsed) { QuotaMeterBar(0.0, color, elapsedFraction = 0.5f) }
      LegendRow(detail.legendProjection) { QuotaMeterBar(35.0, color, projected = true) }
      HorizontalDivider()
      Text(
        text = detail.privacyNote,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun LegendRow(text: String, sample: @Composable () -> Unit) {
  Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
    Box(modifier = Modifier.width(48.dp)) { sample() }
    Text(
      text = text,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.weight(1f),
    )
  }
}
