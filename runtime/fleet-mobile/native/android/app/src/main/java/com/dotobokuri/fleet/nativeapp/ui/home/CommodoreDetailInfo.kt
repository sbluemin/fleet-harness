package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.profile.ProfileApi
import com.dotobokuri.fleet.nativeapp.profile.ProfileCommodoreView
import com.dotobokuri.fleet.nativeapp.profile.ProfileConstants
import com.dotobokuri.fleet.nativeapp.profile.ProfileStrings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * The description above memory on the 「Info」 screen (6272638ac `CommodoreMobileDescription`): the
 * text as it is, and the same edit the profile offers — Cancel restores the stored text, Save writes it.
 */
@Composable
internal fun CommodoreDetailDescription(
  session: ConsoleSessionHandle,
  commodoreId: String,
  view: ProfileCommodoreView,
  korean: Boolean,
  canEdit: Boolean,
  onSaved: (ProfileCommodoreView) -> Unit,
) {
  val palette = rememberHomePalette()
  val strings = remember(korean) { ProfileStrings(if (korean) "ko" else "en") }
  val scope = rememberCoroutineScope()
  val stored = view.state.descriptionText
  var editing by rememberSaveable(commodoreId) { mutableStateOf(false) }
  var draft by rememberSaveable(commodoreId) { mutableStateOf(stored) }
  var saving by remember { mutableStateOf(false) }
  var failure by remember { mutableStateOf<String?>(null) }
  val editLabel = if (korean) "편집" else "Edit"

  Surface(
    shape = RoundedCornerShape(16.dp),
    color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = Modifier.fillMaxWidth().testTag("commodore-detail-description"),
  ) {
    Column(Modifier.padding(16.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
          strings.descriptionSection,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          modifier = Modifier.weight(1f),
        )
        if (canEdit && !editing) {
          TextButton(
            onClick = {
              draft = stored
              failure = null
              editing = true
            },
            modifier = Modifier.testTag("commodore-detail-description-edit"),
          ) { Text(editLabel) }
        }
      }
      Spacer(Modifier.height(6.dp))
      if (!editing) {
        Text(
          text = stored.ifBlank { strings.descriptionPlaceholder },
          style = MaterialTheme.typography.bodyMedium,
          color = if (stored.isBlank()) palette.mutedText else palette.secondaryText,
        )
      } else {
        OutlinedTextField(
          value = draft,
          onValueChange = { draft = it.take(ProfileConstants.MAX_DESCRIPTION_LENGTH) },
          placeholder = { Text(strings.descriptionPlaceholder) },
          enabled = !saving,
          minLines = 4,
          modifier = Modifier.fillMaxWidth().testTag("commodore-detail-description-field"),
        )
        Text(
          strings.descriptionFooter(view.state.descriptionRev, draft.length, ProfileConstants.MAX_DESCRIPTION_LENGTH),
          style = MaterialTheme.typography.labelSmall,
          color = palette.mutedText,
          modifier = Modifier.padding(top = 4.dp),
        )
        failure?.let {
          Text(it, style = MaterialTheme.typography.bodySmall, color = palette.statusError, modifier = Modifier.padding(top = 6.dp))
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
          TextButton(
            onClick = {
              draft = stored
              failure = null
              editing = false
            },
            enabled = !saving,
          ) { Text(strings.cancel) }
          TextButton(
            onClick = {
              if (saving) return@TextButton
              saving = true
              failure = null
              scope.launch {
                try {
                  val updated = ProfileApi(session).updateDescription(commodoreId, draft, strings.languageParam)
                  onSaved(updated)
                  editing = false
                } catch (e: CancellationException) {
                  throw e
                } catch (e: Throwable) {
                  failure = strings.errorMessage(e)
                } finally {
                  saving = false
                }
              }
            },
            enabled = !saving && draft != stored,
            modifier = Modifier.testTag("commodore-detail-description-save"),
          ) { Text(strings.save) }
        }
      }
    }
  }
}
