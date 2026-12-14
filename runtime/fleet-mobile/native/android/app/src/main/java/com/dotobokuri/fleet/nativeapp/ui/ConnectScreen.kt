package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun ConnectScreen(
  state: FleetUiState.Disconnected,
  onLinkChange: (String) -> Unit,
  onConnect: () -> Unit,
) {
  var revealLink by remember { mutableStateOf(false) }
  val keyboardController = LocalSoftwareKeyboardController.current

  Surface(
    modifier = Modifier.fillMaxSize(),
    color = MaterialTheme.colorScheme.background,
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding()
        .imePadding()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = 24.dp, vertical = 32.dp),
      verticalArrangement = Arrangement.Center,
    ) {
      Text(
        text = "Fleet",
        style = MaterialTheme.typography.displaySmall.copy(
          fontFamily = FontFamily.Serif,
          fontWeight = FontWeight.Medium,
          letterSpacing = (-0.5).sp,
        ),
        color = MaterialTheme.colorScheme.onBackground,
      )

      Spacer(modifier = Modifier.height(10.dp))

      Text(
        text = "콘솔 연결",
        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onBackground,
      )

      Spacer(modifier = Modifier.height(6.dp))

      Text(
        text = "콘솔에서 발급한 연결 링크를 입력해 안전하게 연결합니다.",
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )

      Spacer(modifier = Modifier.height(28.dp))

      OutlinedTextField(
        value = state.linkInput,
        onValueChange = onLinkChange,
        modifier = Modifier.fillMaxWidth(),
        enabled = !state.isConnecting,
        singleLine = true,
        label = { Text("연결 링크") },
        placeholder = { Text("fleet://join?code=...") },
        leadingIcon = {
          Icon(
            imageVector = Icons.Outlined.Lock,
            contentDescription = null,
          )
        },
        trailingIcon = {
          IconButton(
            onClick = { revealLink = !revealLink },
            enabled = !state.isConnecting,
          ) {
            Icon(
              imageVector = if (revealLink) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
              contentDescription = if (revealLink) "링크 숨기기" else "링크 표시",
            )
          }
        },
        visualTransformation = if (revealLink) VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(
          keyboardType = KeyboardType.Password,
          imeAction = ImeAction.Done,
          autoCorrectEnabled = false,
        ),
        keyboardActions = KeyboardActions(
          onDone = {
            keyboardController?.hide()
            onConnect()
          },
        ),
        shape = RoundedCornerShape(14.dp),
      )

      if (state.errorMessage != null) {
        Spacer(modifier = Modifier.height(14.dp))
        Surface(
          modifier = Modifier.fillMaxWidth(),
          color = MaterialTheme.colorScheme.errorContainer,
          shape = RoundedCornerShape(12.dp),
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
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
              text = state.errorMessage,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onErrorContainer,
            )
          }
        }
      }

      Spacer(modifier = Modifier.height(20.dp))

      Button(
        onClick = {
          keyboardController?.hide()
          onConnect()
        },
        modifier = Modifier
          .fillMaxWidth()
          .height(52.dp),
        enabled = !state.isConnecting && state.linkInput.isNotBlank(),
        shape = RoundedCornerShape(14.dp),
      ) {
        if (state.isConnecting) {
          CircularProgressIndicator(
            modifier = Modifier.size(20.dp),
            strokeWidth = 2.dp,
            color = MaterialTheme.colorScheme.onPrimary,
          )
          Spacer(modifier = Modifier.width(10.dp))
          Text(
            text = "연결 중…",
            style = MaterialTheme.typography.labelLarge.copy(fontSize = 15.sp),
          )
        } else {
          Text(
            text = "연결",
            style = MaterialTheme.typography.labelLarge.copy(fontSize = 15.sp),
          )
        }
      }
    }
  }
}
