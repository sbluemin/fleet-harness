package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.viewmodel.compose.viewModel
import com.dotobokuri.fleet.nativeapp.R
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleState
import com.dotobokuri.fleet.nativeapp.connections.QrScannerOverlay
import com.dotobokuri.fleet.nativeapp.connections.SecureWindowEffect

/** Opening or dismissing the picker must not invalidate the live session. */
@Composable
fun ConsoleManagerSheet(state: FleetUiState.Connected, vm: FleetViewModel) {
  if (!state.managerVisible) return
  val appLocale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val strings = remember(appLocale) { ConnectionsStrings.forLocale(appLocale) }
  var selected by remember(state.sessionKey) { mutableStateOf<String?>(null) }
  var adding by remember(state.sessionKey) { mutableStateOf(false) }
  var scanning by remember(state.sessionKey) { mutableStateOf(false) }
  var link by remember(state.sessionKey) { mutableStateOf("") }
  val entry = state.consoles.firstOrNull { it.id == selected }
  SecureWindowEffect(active = link.isNotEmpty())
  when {
    // The connected scaffold stays mounted behind the manager. Keep scanner taps in their own window.
    scanning -> Dialog(
      onDismissRequest = { scanning = false },
      properties = DialogProperties(
        usePlatformDefaultWidth = false,
        decorFitsSystemWindows = false,
        dismissOnClickOutside = false,
        securePolicy = SecureFlagPolicy.SecureOn,
      ),
    ) {
      QrScannerOverlay(strings = strings, onAccessLinkScanned = { scanning = false; vm.connectWithLink(it) },
        onCancel = { scanning = false })
    }
    adding -> AddConsoleSheet(
      state = FleetUiState.Disconnected(linkInput = link, errorMessage = state.managerError ?: state.errorMessage),
      strings = strings, isRepair = entry != null, onLinkChange = { link = it },
      onSubmit = { vm.connectWithLink(link) }, onScanQr = { scanning = true },
      onDismiss = { adding = false; link = ""; selected = null },
    )
    entry != null -> ConsoleActionsSheet(
      entry = entry, strings = strings, active = state.activeConsoleId == entry.id, onDismiss = { selected = null },
      onSwitch = { vm.selectConsole(entry.id) }, onReopen = { vm.reopenConsole(entry.id) },
      onCloseLocally = { selected = null; vm.closeConsole(entry.id) }, onRepair = { adding = true },
      onRename = { vm.renameConsole(entry.id, it).also { ok -> if (ok) selected = null } },
      onForget = { if (vm.forgetConsole(entry.id)) selected = null },
    )
    else -> FleetSheet(strings.consolesTitle, vm::dismissConsoleManager) {
      (state.managerError ?: state.errorMessage)?.let { NoticeCallout(it, isError = true) }
      state.consoles.forEach { item ->
        ConsoleRow(item, strings, isConnecting = false, enabled = true,
          onClick = {
            when (item.state) {
              ConsoleState.READY -> vm.selectConsole(item.id)
              ConsoleState.CLOSED -> vm.reopenConsole(item.id)
              ConsoleState.UNPAIRED -> { selected = item.id; adding = true }
            }
          },
          onMoreClick = { selected = item.id }, active = state.activeConsoleId == item.id)
      }
      HorizontalDivider(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), color = LocalFleetTokens.current.hairline)
      FleetSheetAction(Icons.Outlined.Add, strings.addConsole) { adding = true }
      FleetSheetAction(Icons.Outlined.QrCodeScanner, strings.scanAction) { scanning = true }
    }
  }
}

@Composable
fun ConnectScreen(
  state: FleetUiState.Disconnected,
  onLinkChange: (String) -> Unit,
  onConnect: () -> Unit,
) {
  val vm: FleetViewModel = viewModel()
  val appLocale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val strings = remember(appLocale) { ConnectionsStrings.forLocale(appLocale) }
  val isDark = LocalFleetDarkTheme.current

  var showScanner by remember { mutableStateOf(false) }
  var showAddSheet by remember { mutableStateOf(false) }
  var managedConsoleId by remember { mutableStateOf<String?>(null) }

  // Enable FLAG_SECURE only when sensitive link text is present (QR overlay manages its own ref-counted guard).
  SecureWindowEffect(active = state.linkInput.isNotEmpty())

  val addSheetVisible = showAddSheet || (state.consoles.isNotEmpty() && (state.showAddForm || state.repairTargetId != null))
  val managedConsole = managedConsoleId?.let { id -> state.consoles.firstOrNull { it.id == id } }
  val canvasBg = fleetTokens(isDark).canvas

  Box(modifier = Modifier.fillMaxSize()) {
    Surface(modifier = Modifier.fillMaxSize(), color = canvasBg) {
      if (state.isConnecting && state.consoles.isNotEmpty() && !addSheetVisible) {
        Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center,
          horizontalAlignment = Alignment.CenterHorizontally) {
          CircularProgressIndicator()
          Text(strings.connecting, modifier = Modifier.padding(top = 12.dp))
        }
      } else if (state.consoles.isEmpty()) {
        EmptyConnectView(
          state = state,
          strings = strings,
          onLinkChange = onLinkChange,
          onConnect = onConnect,
          onOpenScanner = { showScanner = true },
          onDismissStorageNotice = vm::dismissStorageNotice,
        )
      } else {
        ConsoleManagerView(
          state = state,
          strings = strings,
          onSelect = { entry ->
            when (entry.state) {
              ConsoleState.READY -> vm.selectConsole(entry.id)
              ConsoleState.CLOSED -> vm.reopenConsole(entry.id)
              ConsoleState.UNPAIRED -> { vm.startRepair(entry.id); showAddSheet = true }
            }
          },
          onOpenActions = { managedConsoleId = it.id },
          onAddConsole = { vm.clearError(); showAddSheet = true },
          onOpenScanner = { showScanner = true },
          onDismissStorageNotice = vm::dismissStorageNotice,
        )
      }
    }

    if (addSheetVisible && !showScanner) {
      AddConsoleSheet(
        state = state,
        strings = strings,
        isRepair = state.repairTargetId != null,
        onLinkChange = onLinkChange,
        onSubmit = onConnect,
        onScanQr = { showScanner = true },
        onDismiss = { showAddSheet = false; vm.cancelRepair() },
      )
    }

    if (managedConsole != null && !showScanner) {
      ConsoleActionsSheet(
        entry = managedConsole,
        strings = strings,
        onSwitch = { managedConsoleId = null; vm.selectConsole(managedConsole.id) },
        onReopen = { managedConsoleId = null; vm.reopenConsole(managedConsole.id) },
        onCloseLocally = { managedConsoleId = null; vm.closeConsole(managedConsole.id) },
        onRepair = { managedConsoleId = null; vm.startRepair(managedConsole.id); showAddSheet = true },
        onRename = { label -> vm.renameConsole(managedConsole.id, label).also { if (it) managedConsoleId = null } },
        onForget = { if (vm.forgetConsole(managedConsole.id)) managedConsoleId = null },
        onDismiss = { managedConsoleId = null },
      )
    }

    if (showScanner) {
      QrScannerOverlay(
        strings = strings,
        onAccessLinkScanned = { link ->
          showScanner = false
          showAddSheet = false
          vm.connectWithLink(link)
        },
        onCancel = { showScanner = false },
      )
    }
  }
}

/** First run: what is missing in one line, the link field, one main action and the scanner. */
@Composable
private fun EmptyConnectView(
  state: FleetUiState.Disconnected,
  strings: ConnectionsStrings,
  onLinkChange: (String) -> Unit,
  onConnect: () -> Unit,
  onOpenScanner: () -> Unit,
  onDismissStorageNotice: () -> Unit,
) {
  val tokens = LocalFleetTokens.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val submit = { keyboardController?.hide(); onConnect() }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .statusBarsPadding()
      .navigationBarsPadding()
      .imePadding()
      .verticalScroll(rememberScrollState())
      .padding(horizontal = FleetSpace.Page, vertical = 24.dp),
    contentAlignment = Alignment.Center,
  ) {
    Column(Modifier.widthIn(max = 400.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
      Image(painterResource(R.drawable.fleet_icon), null, Modifier.size(48.dp).clip(RoundedCornerShape(12.dp)))
      Text(
        strings.emptyTitle, Modifier.padding(top = 20.dp).semantics { heading() },
        style = MaterialTheme.typography.titleLarge, color = tokens.textPrimary, textAlign = TextAlign.Center,
      )
      Text(
        strings.emptyBody, Modifier.padding(top = 8.dp, bottom = 24.dp),
        style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary, textAlign = TextAlign.Center,
      )
      state.storageNotice?.let {
        NoticeCallout(it, isError = false, onDismiss = onDismissStorageNotice, closeLabel = strings.close)
      }
      SecureLinkField(state.linkInput, onLinkChange, !state.isConnecting, strings.addPlaceholder, strings, submit)
      state.errorMessage?.let { NoticeCallout(it, isError = true) }
      MainButton(
        if (state.isConnecting) strings.connecting else strings.addSubmit,
        Modifier.fillMaxWidth().padding(top = 16.dp),
        enabled = !state.isConnecting && state.linkInput.isNotBlank(), isBusy = state.isConnecting, onClick = submit,
      )
      TextButton(
        onClick = { keyboardController?.hide(); onOpenScanner() },
        enabled = !state.isConnecting,
        modifier = Modifier.padding(top = 4.dp).heightIn(min = 48.dp),
      ) { Text(strings.scanAction) }
    }
  }
}

/** The one filled action of a page or sheet. */
@Composable
private fun MainButton(
  label: String,
  modifier: Modifier = Modifier,
  enabled: Boolean = true,
  isBusy: Boolean = false,
  danger: Boolean = false,
  onClick: () -> Unit,
) {
  val tokens = LocalFleetTokens.current
  Button(
    onClick = onClick,
    enabled = enabled,
    modifier = modifier.heightIn(min = 52.dp),
    shape = CircleShape,
    colors = ButtonDefaults.buttonColors(
      containerColor = if (danger) tokens.dangerFill else tokens.brass,
      contentColor = if (danger) tokens.onDanger else tokens.onBrass,
    ),
  ) {
    if (isBusy) {
      CircularProgressIndicator(Modifier.padding(end = 8.dp).size(16.dp), strokeWidth = 2.dp, color = LocalContentColor.current)
    }
    Text(label, style = MaterialTheme.typography.bodyLarge)
  }
}

@Composable
private fun ConsoleManagerView(
  state: FleetUiState.Disconnected,
  strings: ConnectionsStrings,
  onSelect: (ConsoleEntry) -> Unit,
  onOpenActions: (ConsoleEntry) -> Unit,
  onAddConsole: () -> Unit,
  onOpenScanner: () -> Unit,
  onDismissStorageNotice: () -> Unit,
) {
  Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
    Box(Modifier.fillMaxWidth().heightIn(min = 56.dp), contentAlignment = Alignment.Center) {
      FleetTitle(strings.consolesTitle, Modifier.semantics { heading() })
    }
    state.storageNotice?.let {
      NoticeCallout(it, isError = false, onDismiss = onDismissStorageNotice, closeLabel = strings.close)
    }
    if (state.errorMessage != null && !state.showAddForm && state.repairTargetId == null) {
      NoticeCallout(state.errorMessage, isError = true)
    }
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
      state.consoles.forEach { entry ->
        ConsoleRow(
          entry = entry,
          strings = strings,
          isConnecting = state.isConnecting && state.connectingConsoleId == entry.id,
          enabled = !state.isConnecting,
          onClick = { onSelect(entry) },
          onMoreClick = { onOpenActions(entry) },
        )
      }
    }
    Column(
      Modifier.fillMaxWidth().padding(horizontal = FleetSpace.Page, vertical = 12.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      MainButton(strings.addConsole, Modifier.fillMaxWidth(), enabled = !state.isConnecting, onClick = onAddConsole)
      TextButton(onOpenScanner, Modifier.heightIn(min = 48.dp), enabled = !state.isConnecting) { Text(strings.scanAction) }
    }
  }
}

/** A name. The second line appears only when the console cannot be used as usual. */
@Composable
private fun ConsoleRow(
  entry: ConsoleEntry,
  strings: ConnectionsStrings,
  isConnecting: Boolean,
  enabled: Boolean,
  onClick: () -> Unit,
  onMoreClick: () -> Unit,
  active: Boolean = false,
) {
  val tokens = LocalFleetTokens.current
  val status = when {
    isConnecting -> strings.connecting
    entry.state == ConsoleState.CLOSED -> strings.statusClosed
    entry.state == ConsoleState.UNPAIRED -> strings.statusUnpaired
    entry.accessGrade != null && entry.isReadOnly -> strings.readOnly
    else -> null
  }
  FleetRow(
    title = entry.label,
    subtitle = status,
    onClick = { if (enabled) onClick() },
    modifier = Modifier.semantics {
      if (active) stateDescription = if (strings.isKorean) "현재 콘솔" else "Current console"
      if (!enabled) disabled()
    },
    leading = {
      Box(Modifier.size(36.dp).clip(CircleShape).background(tokens.surfaceRaised), contentAlignment = Alignment.Center) {
        Text(entry.monogram, style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary)
      }
    },
    trailing = {
      Row(verticalAlignment = Alignment.CenterVertically) {
        if (active) Icon(Icons.Outlined.Check, null, Modifier.size(22.dp), tint = tokens.textPrimary)
        if (isConnecting) {
          CircularProgressIndicator(Modifier.padding(end = 12.dp).size(18.dp), strokeWidth = 2.dp)
        } else {
          FleetIconButton(Icons.Outlined.MoreHoriz, "${entry.label}: ${strings.moreActions}", onMoreClick, enabled = enabled)
        }
      }
    },
  )
}

@Composable
private fun AddConsoleSheet(
  state: FleetUiState.Disconnected,
  strings: ConnectionsStrings,
  isRepair: Boolean,
  onLinkChange: (String) -> Unit,
  onSubmit: () -> Unit,
  onScanQr: () -> Unit,
  onDismiss: () -> Unit,
) {
  val keyboardController = LocalSoftwareKeyboardController.current
  val submit = { keyboardController?.hide(); onSubmit() }
  FleetSheet(
    title = if (isRepair) strings.repairTitle else strings.addConsoleTitle,
    onDismiss = { if (!state.isConnecting) onDismiss() },
    isSecure = true,
  ) {
    Column(Modifier.padding(horizontal = FleetSpace.Page), horizontalAlignment = Alignment.CenterHorizontally) {
      Text(
        strings.linkHint, Modifier.fillMaxWidth().padding(bottom = 12.dp),
        style = MaterialTheme.typography.bodySmall, color = LocalFleetTokens.current.textSecondary,
      )
      SecureLinkField(
        state.linkInput, onLinkChange, !state.isConnecting,
        if (isRepair) strings.repairPlaceholder else strings.addPlaceholder, strings, submit,
      )
      state.errorMessage?.let { NoticeCallout(it, isError = true) }
      MainButton(
        if (state.isConnecting) strings.connecting else if (isRepair) strings.repair else strings.addSubmit,
        Modifier.fillMaxWidth().padding(top = 16.dp),
        enabled = !state.isConnecting && state.linkInput.isNotBlank(), isBusy = state.isConnecting, onClick = submit,
      )
      Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
        TextButton({ keyboardController?.hide(); onScanQr() }, enabled = !state.isConnecting) { Text(strings.scanAction) }
        TextButton(onDismiss, enabled = !state.isConnecting) { Text(strings.cancel) }
      }
    }
  }
}

private enum class ActionMode { MENU, RENAME, CONFIRM_FORGET }

@Composable
private fun ConsoleActionsSheet(
  entry: ConsoleEntry,
  strings: ConnectionsStrings,
  active: Boolean = false,
  onSwitch: () -> Unit,
  onReopen: () -> Unit,
  onCloseLocally: () -> Unit,
  onRepair: () -> Unit,
  onRename: (String) -> Boolean,
  onForget: () -> Unit,
  onDismiss: () -> Unit,
) {
  var mode by remember(entry.id) { mutableStateOf(ActionMode.MENU) }
  var renameValue by remember(entry.id, entry.label) { mutableStateOf(entry.label) }

  FleetSheet(if (mode == ActionMode.CONFIRM_FORGET) strings.forgetConfirmTitle(entry.label) else entry.label, onDismiss) {
    when (mode) {
      ActionMode.MENU -> {
        if (entry.state == ConsoleState.READY && entry.accessGrade != null) {
          FleetGroupNote(
            if (entry.isReadOnly) strings.readOnly else strings.fullControl,
            Modifier.padding(start = 4.dp, end = 4.dp, bottom = 8.dp),
          )
        }
        when (entry.state) {
          ConsoleState.READY -> {
            if (!active) FleetSheetAction(Icons.Outlined.SwapHoriz, strings.switchHere, onClick = onSwitch)
            FleetSheetAction(Icons.Outlined.Close, strings.closeLocally, onClick = onCloseLocally)
          }
          ConsoleState.CLOSED -> FleetSheetAction(Icons.Outlined.Refresh, strings.reconnect, onClick = onReopen)
          ConsoleState.UNPAIRED -> FleetSheetAction(Icons.Outlined.Key, strings.repair, onClick = onRepair)
        }
        FleetSheetAction(Icons.Outlined.Edit, strings.rename) { renameValue = entry.label; mode = ActionMode.RENAME }
        FleetSheetAction(Icons.Outlined.DeleteOutline, strings.forget, danger = true) { mode = ActionMode.CONFIRM_FORGET }
      }
      ActionMode.RENAME -> Column(Modifier.padding(horizontal = FleetSpace.Page)) {
        OutlinedTextField(
          value = renameValue,
          onValueChange = { if (it.length <= 48) renameValue = it },
          modifier = Modifier.fillMaxWidth(),
          singleLine = true,
          label = { Text(strings.renameLabel) },
          shape = FleetShape.Card,
          keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
          keyboardActions = KeyboardActions(onDone = { if (renameValue.isNotBlank()) onRename(renameValue) }),
        )
        SheetButtons(strings.save, strings.cancel, renameValue.isNotBlank(), { mode = ActionMode.MENU }) { onRename(renameValue) }
      }
      ActionMode.CONFIRM_FORGET -> Column(Modifier.padding(horizontal = FleetSpace.Page)) {
        Text(
          if (active) strings.forgetActiveBody else strings.forgetConfirmBody(entry.label),
          style = MaterialTheme.typography.bodyLarge, color = LocalFleetTokens.current.textSecondary,
        )
        SheetButtons(strings.forget, strings.cancel, true, { mode = ActionMode.MENU }, danger = true, onConfirm = onForget)
      }
    }
  }
}

@Composable
private fun SheetButtons(
  confirm: String,
  cancel: String,
  enabled: Boolean,
  onCancel: () -> Unit,
  danger: Boolean = false,
  onConfirm: () -> Unit,
) {
  Column(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    MainButton(confirm, Modifier.fillMaxWidth(), enabled = enabled, danger = danger, onClick = onConfirm)
    TextButton(onCancel, Modifier.heightIn(min = 48.dp)) { Text(cancel) }
  }
}

@Composable
private fun SecureLinkField(
  value: String,
  onValueChange: (String) -> Unit,
  enabled: Boolean,
  placeholder: String,
  strings: ConnectionsStrings,
  onSubmit: () -> Unit,
) {
  OutlinedTextField(
    value = value,
    onValueChange = onValueChange,
    modifier = Modifier.fillMaxWidth(),
    enabled = enabled,
    singleLine = true,
    placeholder = { Text(placeholder) },
    trailingIcon = {
      if (value.isEmpty()) {
        val context = LocalContext.current
        TextButton(enabled = enabled, onClick = {
          val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
          clipboard?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text
            ?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let(onValueChange)
        }) { Text(strings.paste) }
      } else {
        IconButton(onClick = { onValueChange("") }, enabled = enabled) {
          Icon(Icons.Outlined.Close, contentDescription = strings.clearInput)
        }
      }
    },
    visualTransformation = PasswordVisualTransformation(),
    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done, autoCorrectEnabled = false),
    keyboardActions = KeyboardActions(onDone = { onSubmit() }),
    shape = FleetShape.Card,
    colors = OutlinedTextFieldDefaults.colors(
      unfocusedContainerColor = LocalFleetTokens.current.surfaceCapsule,
      focusedContainerColor = LocalFleetTokens.current.surfaceCapsule,
    ),
  )
}

@Composable
private fun NoticeCallout(
  message: String,
  isError: Boolean,
  onDismiss: (() -> Unit)? = null,
  closeLabel: String = "",
) {
  val tokens = LocalFleetTokens.current
  Row(
    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)
      .semantics { if (isError) liveRegion = LiveRegionMode.Polite },
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      message, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
      color = if (isError) tokens.coralInk else tokens.textSecondary,
    )
    if (onDismiss != null) FleetIconButton(Icons.Outlined.Close, closeLabel, onDismiss)
  }
}
