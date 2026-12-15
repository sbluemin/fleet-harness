package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.memory.CommodoreMemoryScreen
import com.dotobokuri.fleet.nativeapp.profile.CommodoreProfileScreen
import com.dotobokuri.fleet.nativeapp.routines.CommodoreRoutinesScreen

data class OwnerConversationRequest(val draft: String? = null, val objectiveId: String? = null)

private enum class OwnerTool(val ko: String, val en: String) {
  PROFILE("프로필", "Profile"), MEMORY("기억", "Memory"), ROUTINES("루틴", "Routines");
  fun title(korean: Boolean) = if (korean) ko else en
}

@Composable
internal fun CommodoreToolsMenu(
  session: ConsoleSessionHandle?,
  commodoreId: String,
  korean: Boolean,
  onRequest: (OwnerConversationRequest) -> Unit,
  label: @Composable () -> Unit,
) {
  if (session == null) {
    label()
    return
  }
  key(session.sessionKey, commodoreId) {
    var expanded by remember { mutableStateOf(false) }
    var selection by remember { mutableStateOf<OwnerTool?>(null) }
    Box {
      Box(Modifier.clickable(onClickLabel = if (korean) "사령관 메뉴" else "Commodore menu") { expanded = true }) {
        label()
      }
      DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
        OwnerTool.entries.forEach { item ->
          DropdownMenuItem(text = { Text(item.title(korean)) }, onClick = {
            expanded = false
            if (session.isValid) selection = item
          })
        }
      }
    }
    selection?.let { item ->
      Dialog(onDismissRequest = { selection = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
          Column(Modifier.safeDrawingPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
              Text(item.title(korean), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
              TextButton(onClick = { selection = null }) { Text(if (korean) "닫기" else "Close") }
            }
            Box(Modifier.weight(1f)) {
              when (item) {
                OwnerTool.PROFILE -> CommodoreProfileScreen(session, commodoreId)
                OwnerTool.MEMORY -> CommodoreMemoryScreen(
                  session, commodoreId,
                  onOpenObjective = { id ->
                    selection = null
                    onRequest(OwnerConversationRequest(objectiveId = id))
                  },
                  onRequestReview = { draft ->
                    selection = null
                    onRequest(OwnerConversationRequest(draft = draft))
                  },
                )
                OwnerTool.ROUTINES -> CommodoreRoutinesScreen(session, commodoreId)
              }
            }
          }
        }
      }
    }
  }
}
