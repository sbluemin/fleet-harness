package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.memory.MemoryProjection
import com.dotobokuri.fleet.nativeapp.profile.ProfileApi
import com.dotobokuri.fleet.nativeapp.profile.ProfileApiException
import com.dotobokuri.fleet.nativeapp.profile.ProfileCommodoreView
import com.dotobokuri.fleet.nativeapp.profile.ProfileConstants
import com.dotobokuri.fleet.nativeapp.profile.ProfileStrings
import kotlinx.coroutines.CancellationException

/** One draft per login and commodore, independent of which panel is showing it. */
internal class DescriptionEditor(
  stored: String = "",
  revision: Int = -1,
  draft: String = stored,
  conflict: Boolean = false,
) {
  var stored by mutableStateOf(stored)
    private set
  var revision by mutableStateOf(revision)
    private set
  var draft by mutableStateOf(draft)
    private set
  var conflict by mutableStateOf(conflict)
    private set
  var editing by mutableStateOf(false)
  var saving by mutableStateOf(false)
    private set
  var failed by mutableStateOf(false)
    private set
  val dirty get() = draft != stored
  val canSave get() = dirty && !saving && editing

  fun change(text: String) {
    if (saving) return
    draft = text.take(ProfileConstants.MAX_DESCRIPTION_LENGTH)
    if (!dirty) conflict = false
  }

  fun receive(text: String, rev: Int) {
    if (rev < revision || (text == stored && rev == revision)) return
    val keep = dirty
    stored = text
    revision = rev
    if (!keep) draft = text
    conflict = dirty
  }

  fun reset() {
    draft = stored
    conflict = false
    failed = false
  }

  suspend fun save(
    session: ConsoleSessionHandle,
    commodoreId: String,
    language: String,
    onUpdated: (ProfileCommodoreView) -> Unit,
  ) {
    if (!canSave || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return
    saving = true
    failed = false
    try {
      val updated = ProfileApi(session).updateDescription(commodoreId, draft, language)
      if (!session.isValid) return
      check(updated.commodoreId == commodoreId)
      receive(updated.state.descriptionText, updated.state.descriptionRev)
      if (updated.state.descriptionRev >= revision) {
        reset()
        editing = false
        onUpdated(updated)
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      failed = true
      if (e is ProfileApiException && e.status == 409) {
        val latest = try {
          ProfileApi(session).loadState(commodoreId, language)
        } catch (cancel: CancellationException) {
          throw cancel
        } catch (_: Exception) {
          null
        }
        if (session.isValid && latest?.commodoreId == commodoreId) {
          receive(latest.state.descriptionText, latest.state.descriptionRev)
          onUpdated(latest)
        }
      }
    } finally {
      saving = false
    }
  }

  companion object {
    val Saver = listSaver<DescriptionEditor, Any>(
      save = { listOf(it.stored, it.revision, it.draft, it.conflict) },
      restore = { DescriptionEditor(it[0] as String, it[1] as Int, it[2] as String, it[3] as Boolean) },
    )
  }
}

@Composable
internal fun CommodoreDetailDescription(
  editor: DescriptionEditor,
  updatedAt: Long?,
  korean: Boolean,
  canEdit: Boolean,
  onSave: () -> Unit,
) {
  val palette = rememberHomePalette()
  val strings = remember(korean) { CommodoreMapStrings(korean) }
  val actions = remember(korean) { ProfileStrings(if (korean) "ko" else "en") }
  val editing = canEdit && editor.editing
  val edit = { editor.editing = true }
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = Modifier.fillMaxWidth().testTag("commodore-detail-description"),
  ) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
          strings.descriptionLabel,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          modifier = Modifier.weight(1f),
        )
        if (canEdit && !editing) {
          TextButton(onClick = edit, modifier = Modifier.testTag("commodore-detail-description-edit")) {
            Text(if (editor.stored.isBlank()) strings.addDescription else strings.edit)
          }
        }
      }
      if (!editing) {
        Text(
          text = editor.stored.ifBlank { strings.descriptionPlaceholder },
          style = MaterialTheme.typography.bodyMedium,
          color = if (editor.stored.isBlank()) palette.mutedText else palette.secondaryText,
          modifier = Modifier.fillMaxWidth().then(if (canEdit) Modifier.clickable(onClick = edit) else Modifier),
        )
        if (editor.stored.isNotBlank()) {
          Text(strings.descriptionRev(editor.revision, MemoryProjection.formatDay(updatedAt ?: 0L)),
            style = MaterialTheme.typography.labelSmall, color = palette.mutedText)
        }
      } else {
        OutlinedTextField(
          value = editor.draft,
          onValueChange = editor::change,
          placeholder = { Text(strings.descriptionPlaceholder) },
          enabled = !editor.saving,
          minLines = 4,
          maxLines = 9,
          modifier = Modifier.fillMaxWidth().testTag("commodore-detail-description-field"),
        )
        Text(strings.descriptionRev(editor.revision, "${editor.draft.length}/8,000"),
          style = MaterialTheme.typography.labelSmall, color = palette.mutedText)
        if (editor.conflict) {
          Surface(shape = RoundedCornerShape(12.dp), color = palette.selectedRowBg) {
            Column(Modifier.padding(12.dp)) {
              Text(strings.conflict(editor.revision), color = palette.primaryText, style = MaterialTheme.typography.bodySmall)
              TextButton(onClick = editor::reset, enabled = !editor.saving) { Text(strings.loadLatest) }
            }
          }
        }
        if (editor.failed) Text(strings.saveFailed, style = MaterialTheme.typography.bodySmall, color = palette.statusError)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
          TextButton(onClick = { editor.reset(); editor.editing = false }, enabled = !editor.saving) { Text(actions.cancel) }
          TextButton(
            onClick = onSave,
            enabled = editor.canSave,
            modifier = Modifier.testTag("commodore-detail-description-save"),
          ) { Text(if (editor.conflict) strings.saveMine else actions.save) }
        }
      }
    }
  }
}
