package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.ui.FleetModalSheet
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.semantics.heading
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle
import com.dotobokuri.fleet.nativeapp.ui.FleetTopBar
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreToolsMenu
import com.dotobokuri.fleet.nativeapp.ui.home.OwnerConversationRequest

internal enum class CommodoreChatSheet { RELAYS }

/** Lets the bar's menu open a sheet the conversation below fills from what it has already read. */
internal val LocalCommodoreChatSheet = compositionLocalOf<MutableState<CommodoreChatSheet?>?> { null }

/** Original records that the chat itself leaves out, newest first. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun <T> RecordSheet(
  title: String,
  empty: String,
  items: List<T>,
  key: (T) -> Any,
  onDismiss: () -> Unit,
  row: @Composable (T) -> Unit,
) {
  FleetModalSheet(
    onDismissRequest = onDismiss,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    shape = FleetShape.Sheet,
    containerColor = LocalFleetTokens.current.surfacePanel,
    contentColor = LocalFleetTokens.current.textPrimary,
  ) {
    FleetTitle(title, Modifier.fillMaxWidth().wrapContentWidth().padding(bottom = 8.dp).semantics { heading() })
    if (items.isEmpty()) {
      Text(empty, Modifier.padding(horizontal = 20.dp, vertical = 24.dp), style = MaterialTheme.typography.bodyLarge, color = LocalFleetTokens.current.textSecondary)
    } else {
      LazyColumn(contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 32.dp)) {
        items(items.asReversed(), key = { key(it) }) { row(it) }
      }
    }
    Spacer(Modifier.navigationBarsPadding())
  }
}

/** Every chat bar: back, who it is, one menu. Who it is opens their details when there are any. */
@Composable
internal fun ChatTopBar(
  name: String,
  backLabel: String,
  onBack: () -> Unit,
  modifier: Modifier = Modifier,
  openLabel: String? = null,
  onOpen: (() -> Unit)? = null,
  avatar: @Composable () -> Unit,
  menu: @Composable () -> Unit,
) {
  FleetTopBar(
    modifier = modifier,
    leading = { FleetIconButton(Icons.AutoMirrored.Rounded.ArrowBack, backLabel, onBack) },
    trailing = { menu() },
  ) {
    ChatIdentity(
      name,
      if (onOpen == null) Modifier else Modifier.clickable(onClickLabel = openLabel, role = Role.Button, onClick = onOpen),
      avatar,
    )
  }
}

@Composable
private fun ChatIdentity(name: String, modifier: Modifier = Modifier, avatar: @Composable () -> Unit) {
  Row(
    modifier.heightIn(min = 48.dp).padding(horizontal = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    avatar()
    FleetTitle(name, Modifier.weight(1f, fill = false))
  }
}

@Composable
internal fun HomeConversationHeader(
  profileSession: ConsoleSessionHandle?,
  profileKorean: Boolean,
  onRequest: (OwnerConversationRequest) -> Unit,
  commodore: CommodoreItem,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  avatarLooks: Map<String, AvatarLook>,
  showBackButton: Boolean,
  onBack: () -> Unit,
  onOpenDrawer: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val korean = profileKorean
  val chatSheet = LocalCommodoreChatSheet.current
  FleetTopBar(
    modifier = modifier
      .statusBarsPadding()
      .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Horizontal)),
    leading = {
      if (showBackButton) {
        FleetIconButton(Icons.AutoMirrored.Rounded.ArrowBack, if (korean) "홈으로 돌아가기" else "Back to Home", onBack)
      } else if (onOpenDrawer != null) {
        FleetIconButton(Icons.Outlined.Menu, if (korean) "탐색 서랍 열기" else "Open navigation drawer", onOpenDrawer)
      }
    },
    trailing = {
      FleetMenuButton(if (korean) "대화 메뉴" else "Conversation menu") { dismiss ->
        if (onOpenDrawer != null) {
          FleetMenuItem(Icons.Outlined.Forum, if (korean) "대화 목록" else "All conversations") { dismiss(); onOpenDrawer() }
        }
        if (chatSheet != null) {
          FleetMenuItem(Icons.Outlined.SwapHoriz, if (korean) "사령관 간 메시지" else "Messages between Commodores") {
            dismiss()
            chatSheet.value = CommodoreChatSheet.RELAYS
          }
        }
      }
    },
  ) {
    CommodoreToolsMenu(profileSession, commodore, korean, commodoreAvatar, avatarLooks, onRequest) {
      ChatIdentity(
        commodore.name,
        Modifier.semantics { contentDescription = "${commodore.name}, ${commodore.status.label(korean)}" },
      ) {
        MongleAvatarView(
          commodoreId = commodore.id,
          avatarLooks = avatarLooks,
          runPhase = commodore.runPhase,
          runStep = commodore.runStep,
          fallbackInitial = commodore.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
          size = 32.dp,
        )
      }
    }
  }
}
