package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.ConversationComposerLink
import com.dotobokuri.fleet.nativeapp.conversation.ConversationComposerOwner
import com.dotobokuri.fleet.nativeapp.conversation.ConversationComposerSection
import com.dotobokuri.fleet.nativeapp.conversation.ConversationStrings
import com.dotobokuri.fleet.nativeapp.conversation.LocalConversationComposerBridge
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale

/**
 * The 「Log」 section of the commodore detail: the log, and under it the conversation's own composer
 * (6272638ac: the phone log sent from its dock). The log list is the log's; no second conversation list
 * is mounted. The composer is borrowed from the conversation of this pane, so the draft, attachments,
 * pending and failed sends and receipts are the conversation's, and a message sent here lands in the
 * same transcript. Without that conversation (another login, another commodore), the log shows alone.
 */
@Composable
internal fun CommodoreLogDestination(
  session: ConsoleSessionHandle,
  commodore: CommodoreItem,
  korean: Boolean,
  onRequest: (OwnerConversationRequest) -> Unit,
) {
  val link = LocalConversationComposerBridge.current?.link?.takeIf { it.isFor(session, commodore.id) }
  Column(Modifier.fillMaxSize()) {
    Box(Modifier.weight(1f).fillMaxWidth()) {
      CommodoreLogScreen(session, commodore, korean, onRequest)
    }
    if (link != null) CommodoreLogComposerDock(link)
  }
}

@Composable
private fun CommodoreLogComposerDock(link: ConversationComposerLink) {
  // Holding the composer locks the conversation's field until this dock leaves.
  DisposableEffect(link) {
    val giveBack = link.lendToLog()
    onDispose { giveBack() }
  }
  val palette = rememberHomePalette()
  val locale = rememberAppLocale()
  val strings = remember(locale) { ConversationStrings(locale) }
  val attachmentStrings = remember(locale) { AttachmentStrings(locale) }
  val uiState by link.controller.uiState.collectAsState()
  Column(Modifier.fillMaxWidth().background(palette.canvas).testTag("commodore-log-composer")) {
    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
    Column(
      Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 10.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      ConversationComposerSection(
        composer = link,
        uiState = uiState,
        owner = ConversationComposerOwner.LOG,
        showHistory = link.showHistory,
        strings = strings,
        attachmentStrings = attachmentStrings,
      )
    }
  }
}
