package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.lifecycle.viewmodel.compose.viewModel
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.mongle.BindMongleRendererLifecycle
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommodoresScreen(
  state: FleetUiState.Connected,
  onRefresh: () -> Unit,
  onDisconnect: () -> Unit,
) {
  BindMongleRendererLifecycle()
  val vm: FleetViewModel = viewModel()
  val strings = ConnectionsStrings.forLocale()
  ConsoleManagerSheet(state, vm)

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = {
      TopAppBar(
        expandedHeight = 64.dp * LocalDensity.current.fontScale.coerceAtLeast(1f),
        colors = TopAppBarDefaults.topAppBarColors(
          containerColor = MaterialTheme.colorScheme.background,
          titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
        title = {
          Column(Modifier.clickable(onClickLabel = strings.consolesTitle, onClick = vm::openConsoleManager)) {
            Text(
              text = "사령관",
              style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
              Text(
                text = state.console.label,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f, fill = false),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (state.isReadOnly) Text(" · ${strings.readOnly}", style = MaterialTheme.typography.labelSmall)
              Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, modifier = Modifier.size(18.dp))
            }
          }
        },
        actions = {
          IconButton(
            onClick = onRefresh,
            enabled = !state.isRefreshing,
          ) {
            Icon(
              imageVector = Icons.Outlined.Refresh,
              contentDescription = "새로고침",
            )
          }
          IconButton(onClick = onDisconnect) {
            Icon(
              imageVector = Icons.AutoMirrored.Outlined.Logout,
              contentDescription = "연결 해제",
            )
          }
        },
      )
    },
  ) { innerPadding ->
    PullToRefreshBox(
      isRefreshing = state.isRefreshing,
      onRefresh = onRefresh,
      modifier = Modifier
        .fillMaxSize()
        .padding(innerPadding),
    ) {
      if (state.commodores.isEmpty() && !state.isRefreshing) {
        Column(
          modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp),
          verticalArrangement = Arrangement.Center,
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          if (state.errorMessage != null) {
            ErrorBanner(message = state.errorMessage, onRetry = onRefresh)
            Spacer(modifier = Modifier.height(16.dp))
          } else {
            Text(
              text = "표시할 사령관이 없습니다.",
              style = MaterialTheme.typography.bodyLarge,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(14.dp))
            OutlinedButton(
              onClick = onRefresh,
              shape = RoundedCornerShape(12.dp),
            ) {
              Text("새로고침")
            }
          }
        }
      } else {
        LazyColumn(
          modifier = Modifier.fillMaxSize(),
          contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          if (state.errorMessage != null) {
            item(key = "__error__") {
              ErrorBanner(message = state.errorMessage, onRetry = onRefresh)
            }
          }

          items(
            items = state.commodores,
            key = { "${state.sessionId}:${it.id}" },
          ) { commodore ->
            CommodoreRowCard(
              commodore = commodore,
              avatarLooks = state.avatarLooks,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun ErrorBanner(
  message: String,
  onRetry: () -> Unit,
) {
  Surface(
    modifier = Modifier.fillMaxWidth(),
    color = MaterialTheme.colorScheme.errorContainer,
    shape = RoundedCornerShape(14.dp),
  ) {
    Row(
      modifier = Modifier.padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        imageVector = Icons.Outlined.ErrorOutline,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.size(18.dp),
      )
      Spacer(modifier = Modifier.width(10.dp))
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.weight(1f),
      )
      TextButton(onClick = onRetry) {
        Text(
          text = "다시 시도",
          color = MaterialTheme.colorScheme.onErrorContainer,
          fontWeight = FontWeight.SemiBold,
        )
      }
    }
  }
}

@Composable
private fun CommodoreRowCard(
  commodore: CommodoreItem,
  avatarLooks: Map<String, AvatarLook>,
) {
  val statusColors = statusBadgeColors(commodore.status)
  val initial = commodore.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F"

  Surface(
    modifier = Modifier.fillMaxWidth(),
    color = MaterialTheme.colorScheme.surface,
    shape = RoundedCornerShape(16.dp),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 14.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      MongleAvatarView(
        commodoreId = commodore.id,
        avatarLooks = avatarLooks,
        runPhase = commodore.runPhase,
        runStep = commodore.runStep,
        fallbackInitial = initial,
        size = 44.dp,
      )

      Spacer(modifier = Modifier.width(14.dp))

      Column(modifier = Modifier.weight(1f)) {
        Text(
          text = commodore.name,
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (!commodore.preview.isNullOrBlank()) {
          Spacer(modifier = Modifier.height(2.dp))
          Text(
            text = commodore.preview,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }

      Spacer(modifier = Modifier.width(12.dp))

      Surface(
        color = statusColors.container,
        shape = RoundedCornerShape(999.dp),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .size(7.dp)
              .clip(CircleShape)
              .background(statusColors.dot),
          )
          Spacer(modifier = Modifier.width(6.dp))
          Text(
            text = commodore.status.labelKo,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
            color = statusColors.text,
          )
        }
      }
    }
  }
}

private data class StatusBadgeColors(
  val container: Color,
  val text: Color,
  val dot: Color,
)

@Composable
private fun statusBadgeColors(status: CommodoreStatus): StatusBadgeColors = when (status) {
  CommodoreStatus.WORKING -> StatusBadgeColors(
    container = Color(0x1F16A34A),
    text = Color(0xFF15803D),
    dot = Color(0xFF16A34A),
  )
  CommodoreStatus.WAITING, CommodoreStatus.RETRYING -> StatusBadgeColors(
    container = Color(0x24D97706),
    text = Color(0xFFB45309),
    dot = Color(0xFFD97706),
  )
  CommodoreStatus.ERROR -> StatusBadgeColors(
    container = MaterialTheme.colorScheme.errorContainer,
    text = MaterialTheme.colorScheme.onErrorContainer,
    dot = MaterialTheme.colorScheme.error,
  )
  CommodoreStatus.IDLE, CommodoreStatus.OFF, CommodoreStatus.UNKNOWN -> StatusBadgeColors(
    container = MaterialTheme.colorScheme.surfaceVariant,
    text = MaterialTheme.colorScheme.onSurfaceVariant,
    dot = MaterialTheme.colorScheme.outline,
  )
}
