package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetDefaults
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetState
import androidx.compose.material3.contentColorFor
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.PopupProperties

/*
 * Every dialog, sheet and menu is a window of its own, and Compose resets the density in a new window to the
 * device's. The text size chosen in the app lives in that density, so these wrappers carry it across. Use them
 * instead of the Compose originals.
 */

/** Runs [content] with the density of the window that opened it. */
@Composable
internal fun KeepTextSize(density: Density, content: @Composable () -> Unit) =
  CompositionLocalProvider(LocalDensity provides density, content = content)

@Composable
internal fun FleetDialog(
  onDismissRequest: () -> Unit,
  properties: DialogProperties = DialogProperties(),
  content: @Composable () -> Unit,
) {
  val density = LocalDensity.current
  Dialog(onDismissRequest, properties) { KeepTextSize(density, content) }
}

@Composable
internal fun FleetAlertDialog(
  onDismissRequest: () -> Unit,
  confirmButton: @Composable () -> Unit,
  dismissButton: (@Composable () -> Unit)? = null,
  title: (@Composable () -> Unit)? = null,
  text: (@Composable () -> Unit)? = null,
) {
  val density = LocalDensity.current
  fun keep(slot: @Composable () -> Unit): @Composable () -> Unit = { KeepTextSize(density, slot) }
  AlertDialog(
    onDismissRequest = onDismissRequest,
    confirmButton = keep(confirmButton),
    dismissButton = dismissButton?.let(::keep),
    title = title?.let(::keep),
    text = text?.let(::keep),
  )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FleetModalSheet(
  onDismissRequest: () -> Unit,
  modifier: Modifier = Modifier,
  sheetState: SheetState = rememberModalBottomSheetState(),
  sheetMaxWidth: Dp = BottomSheetDefaults.SheetMaxWidth,
  shape: Shape = BottomSheetDefaults.ExpandedShape,
  containerColor: Color = BottomSheetDefaults.ContainerColor,
  contentColor: Color = contentColorFor(containerColor),
  dragHandle: (@Composable () -> Unit)? = { BottomSheetDefaults.DragHandle() },
  properties: ModalBottomSheetProperties = ModalBottomSheetDefaults.properties,
  content: @Composable ColumnScope.() -> Unit,
) {
  val density = LocalDensity.current
  ModalBottomSheet(
    onDismissRequest = onDismissRequest,
    modifier = modifier,
    sheetState = sheetState,
    sheetMaxWidth = sheetMaxWidth,
    shape = shape,
    containerColor = containerColor,
    contentColor = contentColor,
    dragHandle = dragHandle,
    properties = properties,
  ) { KeepTextSize(density) { content() } }
}

@Composable
internal fun FleetDropdownMenu(
  expanded: Boolean,
  onDismissRequest: () -> Unit,
  modifier: Modifier = Modifier,
  shape: Shape = MenuDefaults.shape,
  containerColor: Color = MenuDefaults.containerColor,
  properties: PopupProperties = PopupProperties(focusable = true),
  content: @Composable ColumnScope.() -> Unit,
) {
  val density = LocalDensity.current
  DropdownMenu(
    expanded = expanded,
    onDismissRequest = onDismissRequest,
    modifier = modifier,
    shape = shape,
    containerColor = containerColor,
    properties = properties,
  ) { KeepTextSize(density) { content() } }
}
