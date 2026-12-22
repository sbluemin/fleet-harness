package com.dotobokuri.fleet.nativeapp.settings

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentDataType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDataType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay

/** One card per provider: whether it is connected, and only the actions Console allows from a phone. */
@Composable
internal fun SettingsProvidersContent(controller: SettingsConsoleExtrasController, strings: SettingsStrings) {
  val state by controller.state.collectAsState()
  val connections by controller.connections.state.collectAsState()
  val detail = strings.detail

  WatchConsoleExtras(controller, state.sessionEpoch)
  LaunchedEffect(state.sessionEpoch) {
    controller.connections.loadApiKeyState()
    controller.loadAgentSettings()
  }

  Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Text(
      text = detail.providersNote,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )
    if (state.isReadOnlySession) ExtrasNotice(detail.readOnlyBanner)

    AccountProviderCard(SettingsAccountProvider.CLAUDE, "Claude Code", state, connections, strings, controller)
    AnthropicKeyCard(state, connections, strings, controller.connections)
    AccountProviderCard(SettingsAccountProvider.CODEX, "Codex", state, connections, strings, controller)
    ProviderCard("Antigravity", antigravityStatus(state, detail)) {
      Note(detail.localOnly)
    }
  }
}

private enum class ConnectionTone { GOOD, NEEDED, UNKNOWN }

private fun antigravityStatus(state: SettingsConsoleExtrasState, detail: SettingsDetailStrings): Pair<String, ConnectionTone> {
  val status = state.quotaSummary?.provider("antigravity")?.status
    ?: state.agentSettings?.modelLogin?.get("antigravity")
  return when (status) {
    "ok", "stale", "no_subscription" -> detail.connected to ConnectionTone.GOOD
    "expired" -> detail.expired to ConnectionTone.NEEDED
    "signed_out" -> detail.disconnected to ConnectionTone.NEEDED
    null -> detail.checking to ConnectionTone.UNKNOWN
    else -> detail.statusUnknown to ConnectionTone.UNKNOWN
  }
}

@Composable
private fun ProviderCard(name: String, status: Pair<String, ConnectionTone>, content: @Composable () -> Unit) {
  val tokens = LocalFleetTokens.current
  ExtrasCard {
    Row(
      modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = name,
        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.weight(1f),
      )
      when (status.second) {
        ConnectionTone.GOOD -> InfoPill(status.first, tokens.positiveGlow, tokens.positiveInk)
        ConnectionTone.NEEDED -> InfoPill(status.first, tokens.warnGlow, tokens.warnInk)
        ConnectionTone.UNKNOWN -> InfoPill(status.first)
      }
    }
    content()
  }
}

/**
 * A field for one secret. It is masked, never saved with the screen, and emptied the moment it is sent
 * or the screen goes away. It opts out of autofill so no password manager offers to keep the value.
 */
@Composable
private fun SecretField(
  label: String,
  hint: String,
  submitLabel: String,
  busy: Boolean,
  error: String?,
  onSubmit: (String) -> Unit,
) {
  var secret by remember { mutableStateOf("") }
  DisposableEffect(Unit) { onDispose { secret = "" } }
  val submit = {
    val typed = secret
    secret = ""
    if (typed.isNotBlank() && !busy) onSubmit(typed)
  }
  Column(
    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    OutlinedTextField(
      value = secret,
      onValueChange = { secret = it },
      label = { Text(label) },
      singleLine = true,
      enabled = !busy,
      isError = error != null && secret.isEmpty(),
      supportingText = { Text(if (error != null && secret.isEmpty()) error else hint) },
      visualTransformation = PasswordVisualTransformation(),
      keyboardOptions = KeyboardOptions(
        autoCorrectEnabled = false,
        keyboardType = KeyboardType.Password,
        imeAction = ImeAction.Done,
      ),
      keyboardActions = KeyboardActions(onDone = { submit() }),
      modifier = Modifier.fillMaxWidth().semantics { contentDataType = ContentDataType.None },
    )
    Button(onClick = { submit() }, enabled = !busy && secret.isNotBlank(), modifier = Modifier.align(Alignment.End)) {
      Text(submitLabel)
    }
  }
}

@Composable
private fun AnthropicKeyCard(
  state: SettingsConsoleExtrasState,
  connections: SettingsProviderConnectionsState,
  strings: SettingsStrings,
  controller: SettingsProviderConnectionsController,
) {
  val detail = strings.detail
  var confirmDelete by remember { mutableStateOf(false) }
  val status = when (connections.anthropicSignedIn) {
    true -> detail.connected to ConnectionTone.GOOD
    false -> detail.disconnected to ConnectionTone.NEEDED
    null -> (if (connections.apiKeyLoadFailed) detail.statusUnknown else detail.checking) to ConnectionTone.UNKNOWN
  }
  ProviderCard("Anthropic", status) {
    when {
      connections.anthropicSignedIn == null -> if (connections.apiKeyLoadFailed) {
        Note(detail.apiKeyStateFailed)
        ActionRow { TextButton(onClick = controller::loadApiKeyState) { Text(strings.retryAction) } }
      }
      !state.canWriteSession -> Note(strings.readOnlyHint)
      connections.anthropicSignedIn -> {
        connections.apiKeyError?.let { Note(detail.apiKeyError(it), error = true) }
        ActionRow {
          TextButton(onClick = { confirmDelete = true }, enabled = !connections.apiKeyBusy) {
            Text(
              text = if (connections.apiKeyBusy) detail.working else detail.apiKeyDelete,
              color = MaterialTheme.colorScheme.error,
            )
          }
        }
      }
      else -> SecretField(
        label = detail.apiKeyLabel,
        hint = detail.apiKeyHint,
        submitLabel = if (connections.apiKeyBusy) detail.verifying else detail.signIn,
        busy = connections.apiKeyBusy,
        error = connections.apiKeyError?.let(detail::apiKeyError),
        onSubmit = controller::saveAnthropicKey,
      )
    }
  }
  if (confirmDelete) {
    ConfirmDialog(
      title = detail.apiKeyDeleteTitle,
      body = detail.apiKeyDeleteBody,
      confirmLabel = detail.apiKeyDelete,
      cancelLabel = strings.cancelAction,
      onConfirm = {
        confirmDelete = false
        controller.deleteAnthropicKey()
      },
      onDismiss = { confirmDelete = false },
    )
  }
}

@Composable
private fun AccountProviderCard(
  provider: SettingsAccountProvider,
  name: String,
  state: SettingsConsoleExtrasState,
  connections: SettingsProviderConnectionsState,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
) {
  val detail = strings.detail
  val accounts = state.quotaSummary?.accounts(provider.wireId)
  val rows = accounts?.rows.orEmpty()
  val login = connections.login(provider)
  val busy = state.quotaBusy || connections.loggingOutAccountId != null || login.isActive
  var logoutTarget by remember { mutableStateOf<SettingsAccountRow?>(null) }
  val status = when {
    state.quotaSummary == null ->
      (if (state.quotaError == null) detail.checking else detail.statusUnknown) to ConnectionTone.UNKNOWN
    // Older Consoles report one account without a list.
    accounts == null && state.quotaSummary?.provider(provider.wireId)?.status in setOf("ok", "stale") ->
      detail.connected to ConnectionTone.GOOD
    rows.any { !it.needsLogin } -> detail.connected to ConnectionTone.GOOD
    rows.any { it.quota.status == "expired" } -> detail.expired to ConnectionTone.NEEDED
    else -> detail.disconnected to ConnectionTone.NEEDED
  }

  ProviderCard(name, status) {
    rows.forEach { row ->
      Row(
        modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = row.displayName(rows, strings),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
          )
          row.quota.plan?.let {
            Text(
              text = SettingsQuotaRules.displayPlan(name, it),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        if (row.needsLogin) {
          if (state.canWriteSession) {
            TextButton(
              onClick = { controller.connections.startLogin(provider, SettingsLoginIntent.Reauth(row.id)) },
              enabled = !busy,
            ) { Text(detail.signInAgain) }
          }
        } else if (row.id == accounts?.selectedId || state.canWriteSession) {
          AccountChoice(
            selected = row.id == accounts?.selectedId,
            selecting = state.selectingAccountId(provider) == row.id,
            enabled = !busy,
            strings = strings,
            onSelect = { controller.selectAccount(provider, row.id) },
          )
        }
      }
      if (provider == SettingsAccountProvider.CODEX && state.canWriteSession) {
        ActionRow {
          TextButton(onClick = { logoutTarget = row }, enabled = !busy) {
            Text(
              text = if (connections.loggingOutAccountId == row.id) detail.working else detail.signOut,
              color = MaterialTheme.colorScheme.error,
            )
          }
        }
      }
    }
    if (accounts != null && rows.isNotEmpty() && accounts.selected == null) Note(detail.accountsNone)

    val allowed = state.claudeUsageAllowed
    if (provider == SettingsAccountProvider.CLAUDE && allowed != null) {
      HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
      ClaudeUsageSwitch(
        allowed = allowed,
        enabled = state.canWriteSession && !busy,
        strings = strings,
        onChange = controller::setClaudeUsageAllowed,
      )
    }

    state.accountSelectError(provider)?.let { Note(strings.codexSelectErrorMessage(it), error = true) }
    if (provider == SettingsAccountProvider.CLAUDE) {
      state.claudeUsageError?.let { Note(detail.claudeUsageError(it, strings.usageAccountsChanged), error = true) }
    } else {
      connections.logoutError?.let { Note(strings.codexSelectErrorMessage(it), error = true) }
    }

    if (state.canWriteSession && state.quotaSummary != null) {
      LoginSection(provider, name, login, hasAccounts = rows.isNotEmpty(), busy, connections, strings, controller.connections)
    }
    if (provider == SettingsAccountProvider.CLAUDE && rows.isNotEmpty()) Note(detail.claudeLogoutLocalOnly)
  }

  logoutTarget?.let { row ->
    ConfirmDialog(
      title = detail.codexLogoutTitle,
      body = "${row.displayName(rows, strings)}\n\n${detail.codexLogoutBody}",
      confirmLabel = detail.signOut,
      cancelLabel = strings.cancelAction,
      onConfirm = {
        logoutTarget = null
        controller.connections.logoutCodexAccount(row.id)
      },
      onDismiss = { logoutTarget = null },
    )
  }
}

@Composable
private fun LoginSection(
  provider: SettingsAccountProvider,
  name: String,
  login: SettingsLoginState,
  hasAccounts: Boolean,
  busy: Boolean,
  connections: SettingsProviderConnectionsState,
  strings: SettingsStrings,
  controller: SettingsProviderConnectionsController,
) {
  val detail = strings.detail
  when (login) {
    SettingsLoginState.Idle, SettingsLoginState.SignedIn -> {
      if (login == SettingsLoginState.SignedIn) Note(detail.loginSignedIn)
      ActionRow {
        TextButton(
          onClick = {
            controller.startLogin(provider, if (hasAccounts) SettingsLoginIntent.Add else SettingsLoginIntent.Primary)
          },
          enabled = !busy,
        ) { Text(if (hasAccounts) detail.addAccount else detail.signIn) }
      }
    }
    SettingsLoginState.Starting -> {
      Row(
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
        Text(
          text = detail.loginStarting,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.weight(1f),
        )
        TextButton(onClick = { controller.cancelLogin(provider) }) { Text(strings.cancelAction) }
      }
    }
    is SettingsLoginState.Pending -> PendingLogin(provider, login, connections, strings, controller)
    is SettingsLoginState.Failed -> {
      Note(detail.loginFailure(login.reason, name), error = true)
      ActionRow {
        TextButton(onClick = { controller.dismissLogin(provider) }) { Text(strings.cancelAction) }
        TextButton(onClick = { controller.startLogin(provider, login.intent) }, enabled = !busy) { Text(detail.loginRetry) }
      }
    }
  }
}

@Composable
private fun PendingLogin(
  provider: SettingsAccountProvider,
  login: SettingsLoginState.Pending,
  connections: SettingsProviderConnectionsState,
  strings: SettingsStrings,
  controller: SettingsProviderConnectionsController,
) {
  val detail = strings.detail
  val context = LocalContext.current
  val now = rememberClock(1_000L)
  var browserFailed by remember(login.loginId) { mutableStateOf(false) }

  HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
  Column(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(detail.loginPrompt(login), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
    if (login.userCode.isNotBlank()) {
      Text(detail.loginCode, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      SelectionContainer {
        Text(
          text = login.userCode,
          style = MaterialTheme.typography.headlineSmall.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold),
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
    }
    Text(
      text = detail.loginWait(loginCountdown(login.expiresAt - now)),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    if (browserFailed) {
      Text(detail.browserUnavailable, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      TextButton(onClick = { controller.cancelLogin(provider) }) { Text(strings.cancelAction) }
      Button(
        onClick = {
          // The decoder already refused anything but https. The page opens in the person's own browser.
          val intent = Intent(Intent.ACTION_VIEW, Uri.parse(login.url))
            .addCategory(Intent.CATEGORY_BROWSABLE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          browserFailed = runCatching { context.startActivity(intent) }.isFailure
        },
      ) { Text(detail.loginOpenPage) }
    }
  }

  if (provider == SettingsAccountProvider.CLAUDE && login.pasteSupported) {
    if (connections.pasteAccepted) Note(detail.loginPasteAccepted)
    SecretField(
      label = detail.loginPasteLabel,
      hint = detail.loginPasteHint,
      submitLabel = detail.loginPasteSubmit,
      busy = connections.pasteBusy,
      error = connections.pasteError?.let(detail::pasteError),
      onSubmit = controller::submitClaudeCode,
    )
  }
}

private fun loginCountdown(remainingMs: Long): String {
  val seconds = (remainingMs / 1000L).coerceAtLeast(0L)
  return String.format(Locale.US, "%d:%02d", seconds / 60L, seconds % 60L)
}

/** What Console's computer has installed. Installing stays there, so this only offers the commands to copy. */
@Composable
internal fun SettingsRuntimesContent(controller: SettingsConsoleExtrasController, strings: SettingsStrings) {
  val state by controller.state.collectAsState()
  val connections by controller.connections.state.collectAsState()
  val detail = strings.detail
  val snapshot = connections.runtimes

  LaunchedEffect(state.sessionEpoch) { controller.connections.loadRuntimes() }

  Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Text(
      text = detail.runtimesNote,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Text(
        text = snapshot?.checkedAt?.takeIf { it > 0L }?.let { at ->
          val locale = if (strings.language == ResolvedLanguage.KO) Locale.KOREA else Locale.US
          detail.runtimesCheckedAt(DateFormat.getTimeInstance(DateFormat.SHORT, locale).format(Date(at)))
        }.orEmpty(),
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.weight(1f).padding(start = 4.dp),
      )
      TextButton(
        onClick = { controller.connections.loadRuntimes(refresh = true) },
        enabled = !connections.runtimesLoading,
      ) { Text(if (connections.runtimesLoading) detail.runtimesRechecking else detail.runtimesRecheck) }
    }

    if (connections.runtimesFailed) ExtrasNotice(detail.runtimesUnavailable, NoticeTone.ERROR)
    if (snapshot == null) {
      if (connections.runtimesLoading) ExtrasNotice(detail.runtimesLoading)
      return@Column
    }
    if (!snapshot.canManage) ExtrasNotice(detail.runtimesRemote)
    snapshot.runtimes.forEach { RuntimeCard(it, strings) }
  }
}

@Composable
private fun RuntimeCard(runtime: SettingsCliRuntime, strings: SettingsStrings) {
  val detail = strings.detail
  val tokens = LocalFleetTokens.current
  val outdated = runtime.status == "update_available" || runtime.status == "unsupported"
  val keys = listOf(if (runtime.status == "missing") "install" else "update", "altInstall")
    .filter { it in runtime.manualCommands }
  var expanded by remember(runtime.id) { mutableStateOf(false) }

  ExtrasCard {
    Row(
      modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = detail.runtimeName(runtime.id),
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
          text = listOfNotNull(
            runtime.installedVersion,
            runtime.latestVersion.takeIf { it != runtime.installedVersion && (outdated || runtime.installedVersion == null) },
          ).joinToString(" → ") { "v$it" }.ifEmpty { "–" },
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      val status = detail.runtimeStatus(runtime)
      when {
        runtime.activePhase != null -> InfoPill(status)
        runtime.status == "installed" -> InfoPill(status, tokens.positiveGlow, tokens.positiveInk)
        else -> InfoPill(status, tokens.warnGlow, tokens.warnInk)
      }
    }
    if (keys.isEmpty()) return@ExtrasCard
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .clickable(role = Role.Button) { expanded = !expanded }
        .defaultMinSize(minHeight = 48.dp)
        .padding(horizontal = 16.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = detail.runtimesCommands,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.weight(1f),
      )
      Icon(
        imageVector = if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    if (expanded) keys.forEach { key -> CommandRow(detail.runtimeCommand(key), runtime.manualCommands.getValue(key), detail) }
  }
}

@Composable
private fun CommandRow(label: String, command: String, detail: SettingsDetailStrings) {
  val clipboard = LocalClipboardManager.current
  var copied by remember(command) { mutableStateOf(false) }
  LaunchedEffect(copied) {
    if (copied) {
      delay(1_600L)
      copied = false
    }
  }
  Row(
    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, bottom = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Column(modifier = Modifier.weight(1f)) {
      Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      SelectionContainer {
        Text(
          text = command,
          style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
    }
    TextButton(
      onClick = {
        clipboard.setText(AnnotatedString(command))
        copied = true
      },
    ) { Text(if (copied) detail.copied else detail.copy) }
  }
}

@Composable
private fun Note(text: String, error: Boolean = false) {
  Text(
    text = text,
    style = MaterialTheme.typography.bodySmall,
    color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 12.dp),
  )
}

@Composable
private fun ActionRow(content: @Composable () -> Unit) {
  Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp), contentAlignment = Alignment.CenterEnd) {
    Row(verticalAlignment = Alignment.CenterVertically) { content() }
  }
}
