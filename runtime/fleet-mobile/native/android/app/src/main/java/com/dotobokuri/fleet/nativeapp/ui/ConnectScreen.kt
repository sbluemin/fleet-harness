package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInVertically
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
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.viewmodel.compose.viewModel
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleState
import com.dotobokuri.fleet.nativeapp.connections.QrScannerOverlay
import com.dotobokuri.fleet.nativeapp.connections.SecureWindowEffect

private val MonogramTones = listOf(
  Color(0xFF2B6CB0), Color(0xFF0F766E), Color(0xFFB45309), Color(0xFF6B21A8),
  Color(0xFFBE123C), Color(0xFF3F6212), Color(0xFF3730A3), Color(0xFF991B1B),
)

/** Opening or dismissing the picker must not invalidate the live session. */
@OptIn(ExperimentalMaterial3Api::class)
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
      QrScannerOverlay(strings = strings, onAccessLinkScanned = vm::connectWithLink,
        onCancel = { scanning = false })
    }
    adding -> AddConsoleSheet(
      state = FleetUiState.Disconnected(linkInput = link, errorMessage = state.errorMessage),
      strings = strings, isRepair = entry != null, onLinkChange = { link = it },
      onSubmit = { vm.connectWithLink(link) }, onScanQr = { scanning = true },
      onDismiss = { adding = false; link = ""; selected = null },
    )
    entry != null -> ConsoleActionsSheet(
      entry = entry, strings = strings, onDismiss = { selected = null },
      onSwitch = { vm.selectConsole(entry.id) }, onReopen = { vm.reopenConsole(entry.id) },
      onCloseLocally = { selected = null; vm.closeConsole(entry.id) }, onRepair = { adding = true },
      onRename = { vm.renameConsole(entry.id, it).also { ok -> if (ok) selected = null } },
      onForget = { if (vm.forgetConsole(entry.id)) selected = null },
    )
    else -> ModalBottomSheet(onDismissRequest = vm::dismissConsoleManager,
      sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
      Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
          Text(strings.consolesTitle, fontWeight = FontWeight.SemiBold)
          IconButton(onClick = vm::dismissConsoleManager, modifier = Modifier.align(Alignment.CenterEnd)) {
            Icon(Icons.Outlined.Close, contentDescription = strings.close)
          }
        }
        state.errorMessage?.let { NoticeCallout(it, isError = true) }
        state.consoles.forEach { item ->
          ConsoleRowCard(item, strings, isConnecting = false, enabled = true,
            onClick = {
              when (item.state) {
                ConsoleState.READY -> vm.selectConsole(item.id)
                ConsoleState.CLOSED -> vm.reopenConsole(item.id)
                ConsoleState.UNPAIRED -> { selected = item.id; adding = true }
              }
            },
            onMoreClick = { selected = item.id }, active = state.activeConsoleId == item.id)
        }
        HorizontalDivider(Modifier.padding(vertical = 12.dp))
        SheetActionRow(Icons.Outlined.Add, strings.addConsole) { adding = true }
        Spacer(Modifier.navigationBarsPadding().height(16.dp))
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectScreen(
  state: FleetUiState.Disconnected,
  onLinkChange: (String) -> Unit,
  onConnect: () -> Unit,
) {
  val vm: FleetViewModel = viewModel()
  val appLocale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val strings = remember(appLocale) { ConnectionsStrings.forLocale(appLocale) }
  val isDark = isSystemInDarkTheme()

  var showScanner by remember { mutableStateOf(false) }
  var showAddSheet by remember { mutableStateOf(false) }
  var managedConsoleId by remember { mutableStateOf<String?>(null) }

  // Enable FLAG_SECURE only when sensitive link text is present (QR overlay manages its own ref-counted guard).
  SecureWindowEffect(active = state.linkInput.isNotEmpty())

  val addSheetVisible = showAddSheet || (state.consoles.isNotEmpty() && (state.showAddForm || state.repairTargetId != null))
  val managedConsole = managedConsoleId?.let { id -> state.consoles.firstOrNull { it.id == id } }
  val canvasBg = if (isDark) Color(0xFF050505) else Color(0xFFF5F5F5)

  Box(modifier = Modifier.fillMaxSize()) {
    Surface(modifier = Modifier.fillMaxSize(), color = canvasBg) {
      if (state.isConnecting && state.consoles.isNotEmpty() && !addSheetVisible) {
        Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center,
          horizontalAlignment = Alignment.CenterHorizontally) {
          CircularProgressIndicator()
          Text(strings.connecting, modifier = Modifier.padding(top = 12.dp))
        }
      } else if (state.consoles.isEmpty()) {
        EmptyConnectCardView(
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

/**
 * 0-console empty view matching the 6272638ac reference card layout:
 * soft neutral backdrop, centered rounded card, F monogram tile, large title, body,
 * link field, and side-by-side "Add console" + "QR" actions with calm entrance motion.
 */
@Composable
private fun EmptyConnectCardView(
  state: FleetUiState.Disconnected,
  strings: ConnectionsStrings,
  onLinkChange: (String) -> Unit,
  onConnect: () -> Unit,
  onOpenScanner: () -> Unit,
  onDismissStorageNotice: () -> Unit,
) {
  var entered by remember { mutableStateOf(false) }
  val keyboardController = LocalSoftwareKeyboardController.current

  LaunchedEffect(Unit) { entered = true }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .statusBarsPadding()
      .navigationBarsPadding()
      .imePadding()
      .verticalScroll(rememberScrollState())
      .padding(horizontal = 20.dp, vertical = 24.dp),
    contentAlignment = Alignment.Center,
  ) {
    AnimatedVisibility(
      visible = entered,
      enter = fadeIn(tween(220, easing = FastOutSlowInEasing)) +
        slideInVertically(tween(260, easing = FastOutSlowInEasing)) { it / 16 },
    ) {
      Surface(
        modifier = Modifier
          .fillMaxWidth()
          .widthIn(max = 400.dp),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(24.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
      ) {
        Column(
          modifier = Modifier.padding(horizontal = 24.dp, vertical = 28.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          Box(
            modifier = Modifier
              .size(48.dp)
              .clip(RoundedCornerShape(14.dp))
              .background(MaterialTheme.colorScheme.surfaceVariant),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = "F",
              style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurface,
            )
          }

          Spacer(modifier = Modifier.height(22.dp))

          Text(
            text = strings.emptyTitle,
            style = MaterialTheme.typography.headlineMedium.copy(
              fontWeight = FontWeight.Bold,
              lineHeight = 34.sp,
            ),
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center,
          )

          Spacer(modifier = Modifier.height(14.dp))

          Text(
            text = strings.emptyBody,
            style = MaterialTheme.typography.bodyMedium.copy(lineHeight = 22.sp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
          )

          if (state.storageNotice != null) {
            Spacer(modifier = Modifier.height(16.dp))
            NoticeCallout(state.storageNotice, isError = false, onDismiss = onDismissStorageNotice, closeLabel = strings.close)
          }

          Spacer(modifier = Modifier.height(22.dp))

          SecureLinkField(
            value = state.linkInput,
            onValueChange = onLinkChange,
            enabled = !state.isConnecting,
            placeholder = strings.addPlaceholder,
            clearLabel = strings.clearInput,
            onSubmit = { keyboardController?.hide(); onConnect() },
          )

          if (state.errorMessage != null) {
            Spacer(modifier = Modifier.height(12.dp))
            NoticeCallout(state.errorMessage, isError = true)
          }

          Spacer(modifier = Modifier.height(16.dp))

          Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Button(
              onClick = { keyboardController?.hide(); onConnect() },
              enabled = !state.isConnecting && state.linkInput.isNotBlank(),
              shape = RoundedCornerShape(10.dp),
              contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
              modifier = Modifier.height(42.dp),
            ) {
              if (state.isConnecting) {
                CircularProgressIndicator(
                  modifier = Modifier.size(16.dp),
                  strokeWidth = 2.dp,
                  color = MaterialTheme.colorScheme.onPrimary,
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(strings.connecting, style = MaterialTheme.typography.labelLarge)
              } else {
                Text(strings.addSubmit, style = MaterialTheme.typography.labelLarge)
              }
            }

            OutlinedButton(
              onClick = { keyboardController?.hide(); onOpenScanner() },
              enabled = !state.isConnecting,
              shape = RoundedCornerShape(10.dp),
              border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
              contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
              modifier = Modifier.height(42.dp),
            ) {
              Text(strings.scanQr, style = MaterialTheme.typography.labelLarge)
            }
          }
        }
      }
    }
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
  Column(
    modifier = Modifier
      .fillMaxSize()
      .statusBarsPadding()
      .navigationBarsPadding()
      .padding(horizontal = 20.dp, vertical = 20.dp),
  ) {
    Text(
      text = strings.wordmark,
      style = MaterialTheme.typography.headlineMedium.copy(
        fontFamily = FontFamily.Serif,
        fontWeight = FontWeight.Medium,
        letterSpacing = (-0.5).sp,
      ),
      color = MaterialTheme.colorScheme.onBackground,
    )
    Spacer(modifier = Modifier.height(4.dp))
    Text(
      text = strings.consolesTitle,
      style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

    if (state.storageNotice != null) {
      Spacer(modifier = Modifier.height(12.dp))
      NoticeCallout(state.storageNotice, isError = false, onDismiss = onDismissStorageNotice, closeLabel = strings.close)
    }
    if (state.errorMessage != null && !state.showAddForm && state.repairTargetId == null) {
      Spacer(modifier = Modifier.height(12.dp))
      NoticeCallout(state.errorMessage, isError = true)
    }

    Spacer(modifier = Modifier.height(16.dp))

    Column(
      modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      state.consoles.forEach { entry ->
        ConsoleRowCard(
          entry = entry,
          strings = strings,
          isConnecting = state.isConnecting && state.connectingConsoleId == entry.id,
          enabled = !state.isConnecting,
          onClick = { onSelect(entry) },
          onMoreClick = { onOpenActions(entry) },
        )
      }
    }

    Spacer(modifier = Modifier.height(14.dp))

    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Button(
        onClick = onAddConsole,
        enabled = !state.isConnecting,
        modifier = Modifier.weight(1f).height(48.dp),
        shape = RoundedCornerShape(12.dp),
      ) {
        Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(strings.addConsole, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
      OutlinedButton(
        onClick = onOpenScanner,
        enabled = !state.isConnecting,
        modifier = Modifier.height(48.dp),
        shape = RoundedCornerShape(12.dp),
      ) {
        Icon(Icons.Outlined.QrCodeScanner, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(strings.scanQr)
      }
    }
  }
}

@Composable
private fun ConsoleRowCard(
  entry: ConsoleEntry,
  strings: ConnectionsStrings,
  isConnecting: Boolean,
  enabled: Boolean,
  onClick: () -> Unit,
  onMoreClick: () -> Unit,
  active: Boolean = false,
) {
  val tone = MonogramTones[entry.toneIndex.mod(MonogramTones.size)]
  val (statusText, dotColor) = when (entry.state) {
    ConsoleState.READY -> strings.statusReady to Color(0xFF16A34A)
    ConsoleState.CLOSED -> strings.statusClosed to MaterialTheme.colorScheme.outline
    ConsoleState.UNPAIRED -> strings.statusUnpaired to MaterialTheme.colorScheme.error
  }

  Surface(
    modifier = Modifier.fillMaxWidth(),
    color = MaterialTheme.colorScheme.surface,
    shape = RoundedCornerShape(16.dp),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    val rowModifier = Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = onClick)
      .padding(start = 14.dp, top = 12.dp, bottom = 12.dp, end = 6.dp)
    if (LocalDensity.current.fontScale >= 1.3f) {
      Column(rowModifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
          if (active) {
            Icon(Icons.Outlined.Check, contentDescription = null)
            Text(if (strings.isKorean) "현재 콘솔" else "Current console", style = MaterialTheme.typography.labelMedium)
          }
          Spacer(Modifier.weight(1f))
          if (isConnecting) {
            CircularProgressIndicator(Modifier.size(20.dp))
          } else {
            IconButton(onClick = onMoreClick, enabled = enabled) {
              Icon(Icons.Outlined.MoreVert, contentDescription = "${entry.label}: ${strings.moreActions}")
            }
          }
        }
        Text(entry.label, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Medium)
        Text(if (isConnecting) strings.connecting else statusText, style = MaterialTheme.typography.bodyMedium)
        if (entry.state == ConsoleState.READY && entry.accessGrade != null) {
          Text(if (entry.isReadOnly) strings.readOnly else if (strings.isKorean) "전체 제어" else "Full control",
            style = MaterialTheme.typography.bodyMedium)
        }
      }
      return@Surface
    }
    Row(modifier = rowModifier, verticalAlignment = Alignment.CenterVertically) {
      Box(
        modifier = Modifier.size(40.dp).clip(CircleShape).background(tone.copy(alpha = 0.16f)),
        contentAlignment = Alignment.Center,
      ) {
        Text(entry.monogram, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold), color = tone)
      }
      Spacer(modifier = Modifier.width(12.dp))
      Column(modifier = Modifier.weight(1f)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(
            text = entry.label,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (entry.isReadOnly) {
            Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(999.dp)) {
              Text(
                text = strings.readOnly,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
              )
            }
          }
        }
        Spacer(modifier = Modifier.height(3.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
          Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(dotColor))
          Spacer(modifier = Modifier.width(6.dp))
          Text(
            text = if (isConnecting) strings.connecting else statusText,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      if (isConnecting) {
        CircularProgressIndicator(modifier = Modifier.padding(end = 12.dp).size(18.dp), strokeWidth = 2.dp)
      } else {
        if (active) Icon(Icons.Outlined.Check, contentDescription = if (strings.isKorean) "현재 콘솔" else "Current console")
        IconButton(onClick = onMoreClick, enabled = enabled) {
          Icon(
            Icons.Outlined.MoreVert,
            contentDescription = "${entry.label}: ${strings.moreActions}",
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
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

  ModalBottomSheet(
    onDismissRequest = { if (!state.isConnecting) onDismiss() },
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 20.dp, vertical = 8.dp),
    ) {
      Text(
        text = if (isRepair) strings.repairTitle else strings.addConsoleTitle,
        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
      )
      Spacer(modifier = Modifier.height(6.dp))
      Text(strings.linkHint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      Spacer(modifier = Modifier.height(14.dp))
      SecureLinkField(
        value = state.linkInput,
        onValueChange = onLinkChange,
        enabled = !state.isConnecting,
        placeholder = if (isRepair) strings.repairPlaceholder else strings.addPlaceholder,
        clearLabel = strings.clearInput,
        onSubmit = { keyboardController?.hide(); onSubmit() },
      )
      if (state.errorMessage != null) {
        Spacer(modifier = Modifier.height(12.dp))
        NoticeCallout(state.errorMessage, isError = true)
      }
      Spacer(modifier = Modifier.height(16.dp))
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(
          onClick = { keyboardController?.hide(); onScanQr() },
          enabled = !state.isConnecting,
          shape = RoundedCornerShape(10.dp),
        ) { Text(strings.scanQr) }
        Spacer(modifier = Modifier.weight(1f))
        TextButton(onClick = onDismiss, enabled = !state.isConnecting) { Text(strings.cancel) }
        Button(
          onClick = { keyboardController?.hide(); onSubmit() },
          enabled = !state.isConnecting && state.linkInput.isNotBlank(),
          shape = RoundedCornerShape(10.dp),
        ) {
          if (state.isConnecting) {
            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
          } else {
            Text(if (isRepair) strings.repair else strings.addSubmit)
          }
        }
      }
      Spacer(modifier = Modifier.height(16.dp))
    }
  }
}

private enum class ActionMode { MENU, RENAME, CONFIRM_FORGET }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConsoleActionsSheet(
  entry: ConsoleEntry,
  strings: ConnectionsStrings,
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

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 20.dp, vertical = 8.dp),
    ) {
      Text(strings.manageThisConsole, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
      Spacer(modifier = Modifier.height(2.dp))
      Text(entry.label, style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
      Spacer(modifier = Modifier.height(12.dp))

      when (mode) {
        ActionMode.MENU -> {
          when (entry.state) {
            ConsoleState.READY -> {
              SheetActionRow(Icons.Outlined.SwapHoriz, strings.switchHere, onClick = onSwitch)
              SheetActionRow(Icons.Outlined.Close, strings.closeLocally, onClick = onCloseLocally)
            }
            ConsoleState.CLOSED -> SheetActionRow(Icons.Outlined.Refresh, strings.reconnect, onClick = onReopen)
            ConsoleState.UNPAIRED -> SheetActionRow(Icons.Outlined.Key, strings.repair, onClick = onRepair)
          }
          SheetActionRow(Icons.Outlined.Edit, strings.rename) { renameValue = entry.label; mode = ActionMode.RENAME }
          if (entry.state != ConsoleState.UNPAIRED) SheetActionRow(Icons.Outlined.Link, strings.repair, onClick = onRepair)
          HorizontalDivider(modifier = Modifier.padding(vertical = 8.dp))
          SheetActionRow(Icons.Outlined.DeleteOutline, strings.forget, danger = true) { mode = ActionMode.CONFIRM_FORGET }
        }
        ActionMode.RENAME -> {
          OutlinedTextField(
            value = renameValue,
            onValueChange = { if (it.length <= 48) renameValue = it },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            label = { Text(strings.renameLabel) },
            shape = RoundedCornerShape(12.dp),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { if (renameValue.isNotBlank()) onRename(renameValue) }),
          )
          Spacer(modifier = Modifier.height(14.dp))
          Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = { mode = ActionMode.MENU }) { Text(strings.cancel) }
            Spacer(modifier = Modifier.width(8.dp))
            Button(onClick = { onRename(renameValue) }, enabled = renameValue.isNotBlank(), shape = RoundedCornerShape(10.dp)) {
              Text(strings.save)
            }
          }
        }
        ActionMode.CONFIRM_FORGET -> {
          Text(strings.forgetConfirmTitle(entry.label), style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
          Spacer(modifier = Modifier.height(8.dp))
          Text(strings.forgetConfirmBody(entry.label), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
          Spacer(modifier = Modifier.height(16.dp))
          Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = { mode = ActionMode.MENU }) { Text(strings.cancel) }
            Spacer(modifier = Modifier.width(8.dp))
            Button(
              onClick = onForget,
              colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError),
              shape = RoundedCornerShape(10.dp),
            ) { Text(strings.forget) }
          }
        }
      }
      Spacer(modifier = Modifier.height(16.dp))
    }
  }
}

@Composable
private fun SheetActionRow(icon: ImageVector, label: String, danger: Boolean = false, onClick: () -> Unit) {
  val tint = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
  Row(
    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 14.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
    Spacer(modifier = Modifier.width(14.dp))
    Text(label, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium), color = tint)
  }
}

@Composable
private fun SecureLinkField(
  value: String,
  onValueChange: (String) -> Unit,
  enabled: Boolean,
  placeholder: String,
  clearLabel: String,
  onSubmit: () -> Unit,
) {
  OutlinedTextField(
    value = value,
    onValueChange = onValueChange,
    modifier = Modifier.fillMaxWidth(),
    enabled = enabled,
    singleLine = true,
    placeholder = { Text(placeholder) },
    trailingIcon = if (value.isEmpty()) null else {
      { IconButton(onClick = { onValueChange("") }, enabled = enabled) {
          Icon(Icons.Outlined.Close, contentDescription = clearLabel)
        }
      }
    },
    visualTransformation = PasswordVisualTransformation(),
    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done, autoCorrectEnabled = false),
    keyboardActions = KeyboardActions(onDone = { onSubmit() }),
    shape = RoundedCornerShape(12.dp),
    colors = OutlinedTextFieldDefaults.colors(
      unfocusedContainerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
      focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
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
  val bg = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer
  val fg = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer
  Surface(modifier = Modifier.fillMaxWidth(), color = bg, shape = RoundedCornerShape(12.dp)) {
    Row(
      modifier = Modifier.padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = if (onDismiss != null) 6.dp else 14.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(if (isError) Icons.Outlined.ErrorOutline else Icons.Outlined.Info, contentDescription = null, tint = fg, modifier = Modifier.size(18.dp))
      Spacer(modifier = Modifier.width(10.dp))
      Text(message, style = MaterialTheme.typography.bodySmall, color = fg, modifier = Modifier.weight(1f))
      if (onDismiss != null) {
        IconButton(onClick = onDismiss) {
          Icon(Icons.Outlined.Close, contentDescription = closeLabel, tint = fg, modifier = Modifier.size(18.dp))
        }
      }
    }
  }
}
