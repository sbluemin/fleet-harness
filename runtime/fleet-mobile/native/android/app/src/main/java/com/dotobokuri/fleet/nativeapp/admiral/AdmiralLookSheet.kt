package com.dotobokuri.fleet.nativeapp.admiral

import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomePalette
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private val ADMIRAL_PREVIEW_STATES = listOf("idle", "working", "complete", "attention")

internal class AdmiralLookLabels(val ko: Boolean) {
  val title: String get() = ko.word("제독 외형 꾸미기", "Admiral Look")
  val close: String get() = ko.word("닫기", "Close")
  val reset: String get() = ko.word("처음 값으로", "Reset")
  val toneLabel: String get() = ko.word("별빛 톤", "Body Tone")
  val hatLabel: String get() = ko.word("모자", "Headwear")
  val capeLabel: String get() = ko.word("망토 스타일", "Cape Style")
  val trailLabel: String get() = ko.word("발걸음 궤적", "Footstep Trail")
  val previewLabel: String get() = ko.word("미리보기", "Preview")
  val cancel: String get() = ko.word("취소", "Cancel")
  val save: String get() = ko.word("저장", "Save")
  val saved: String get() = ko.word("제독 외형을 저장했어요", "Admiral look saved")
  val saveFailed: String get() = ko.word("외형을 저장하지 못했어요. 다시 시도해 주세요.", "Couldn't save the look. Try again.")

  fun tone(key: String): String = when (key) {
    "crimson" -> ko.word("크림슨 레드", "Crimson")
    "amber" -> ko.word("별빛 앰버", "Amber")
    "moss" -> ko.word("초원 그린", "Moss Green")
    "teal" -> ko.word("에메랄드 틸", "Teal")
    "cerulean" -> ko.word("하늘 세룰리안", "Cerulean")
    "indigo" -> ko.word("밤하늘 인디고", "Indigo")
    "plum" -> ko.word("라벤더 플럼", "Plum")
    "rose" -> ko.word("벚꽃 로즈", "Rose")
    else -> key
  }

  fun hat(key: String): String = when (key) {
    "admiral" -> ko.word("제독 모자", "Admiral Cap")
    "crown" -> ko.word("황금 왕관", "Gold Crown")
    "explorer" -> ko.word("탐험가 모자", "Explorer Hat")
    "flower_crown" -> ko.word("들꽃 화관", "Wildflower Crown")
    "none" -> ko.word("모자 없음", "No Hat")
    else -> key
  }

  fun cape(key: String): String = when (key) {
    "starlight" -> ko.word("별빛 망토", "Starlight")
    "hero" -> ko.word("영웅 망토", "Hero Crimson")
    "forest" -> ko.word("숲의 망토", "Forest Moss")
    "aurora" -> ko.word("오로라 망토", "Aurora Cape")
    "none" -> ko.word("망토 없음", "No Cape")
    else -> key
  }

  fun trail(key: String): String = when (key) {
    "stardust" -> ko.word("별가루", "Stardust")
    "sakura" -> ko.word("벚꽃 잎", "Sakura")
    "rainbow" -> ko.word("무지개", "Rainbow")
    "none" -> ko.word("끔", "Off")
    else -> key
  }

  fun previewState(key: String): String = when (key) {
    "working" -> ko.word("진행 중", "Working")
    "complete" -> ko.word("완료", "Complete")
    "attention" -> ko.word("확인 필요", "Attention")
    else -> ko.word("대기 중", "Idle")
  }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun AdmiralLookSheet(
  store: AdmiralStore,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  val ko = isAppKorean()
  val labels = remember(ko) { AdmiralLookLabels(ko) }
  val palette = rememberHomePalette()
  val scope = rememberCoroutineScope()

  val initial = store.state.style
  var baseline by remember { mutableStateOf(initial) }
  var tone by rememberSaveable { mutableStateOf(initial.tone) }
  var hat by rememberSaveable { mutableStateOf(initial.hat) }
  var cape by rememberSaveable { mutableStateOf(initial.cape) }
  var trail by rememberSaveable { mutableStateOf(initial.trail) }
  var picked by rememberSaveable { mutableStateOf(false) }
  var previewState by rememberSaveable { mutableStateOf("idle") }
  var saving by remember { mutableStateOf(false) }
  var failure by remember { mutableStateOf<String?>(null) }

  val busy by rememberUpdatedState(saving)
  val sheetState = rememberModalBottomSheetState(
    skipPartiallyExpanded = true,
    confirmValueChange = { it != SheetValue.Hidden || !busy },
  )

  LaunchedEffect(store) {
    try {
      val latest = store.readStyle()
      baseline = latest
      if (!picked) {
        tone = latest.tone
        hat = latest.hat
        cape = latest.cape
        trail = latest.trail
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      // Fall back to the already-loaded state.style when the read fails.
    }
  }

  val draft = AdmiralStyle(tone = tone, hat = hat, cape = cape, trail = trail)
  val dirty = draft != baseline
  val isDefault = draft == AdmiralStyle.DEFAULT

  val save: () -> Unit = save@{
    if (saving) return@save
    if (!dirty) {
      onClose()
      return@save
    }
    saving = true
    failure = null
    scope.launch {
      try {
        store.saveStyle(draft)
        Toast.makeText(context, labels.saved, Toast.LENGTH_SHORT).show()
        onClose()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        val code = (e as? AdmiralFailure)?.code
        failure = if (!code.isNullOrBlank()) localizeAdmiralError(code, ko) else labels.saveFailed
      } finally {
        saving = false
      }
    }
  }

  ModalBottomSheet(
    onDismissRequest = { if (!saving) onClose() },
    sheetState = sheetState,
    sheetMaxWidth = 640.dp,
    containerColor = palette.canvas,
    dragHandle = null,
    modifier = Modifier.testTag("admiral-look-sheet"),
  ) {
    Column(
      Modifier
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .verticalScroll(rememberScrollState())
        .padding(horizontal = 16.dp)
        .navigationBarsPadding(),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Row(
        Modifier.fillMaxWidth().padding(top = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = labels.title,
          modifier = Modifier.weight(1f),
          style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.Bold,
          color = palette.primaryText,
        )
        TextButton(
          onClick = {
            picked = true
            tone = AdmiralStyle.DEFAULT.tone
            hat = AdmiralStyle.DEFAULT.hat
            cape = AdmiralStyle.DEFAULT.cape
            trail = AdmiralStyle.DEFAULT.trail
          },
          enabled = !saving && !isDefault,
        ) { Text(labels.reset) }
        IconButton(onClick = { if (!saving) onClose() }) {
          Icon(Icons.Rounded.Close, labels.close, tint = palette.primaryText)
        }
      }

      Spacer(Modifier.height(10.dp))

      Box(
        modifier = Modifier
          .size(120.dp)
          .semantics { contentDescription = "${labels.tone(tone)} · ${labels.hat(hat)}" },
        contentAlignment = Alignment.Center,
      ) {
        AdmiralAvatarView(
          style = draft,
          state = previewState,
          attentionTone = "warn",
          sizeDp = 116.dp,
        )
      }

      Spacer(Modifier.height(10.dp))

      // Preview state selector
      FlowRow(
        modifier = Modifier.fillMaxWidth().selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        ADMIRAL_PREVIEW_STATES.forEach { stateKey ->
          val selected = stateKey == previewState
          Box(
            Modifier
              .heightIn(min = 32.dp)
              .background(if (selected) palette.selectedRowBg else Color.Transparent, CircleShape)
              .selectable(selected = selected, role = Role.RadioButton) { previewState = stateKey }
              .padding(horizontal = 10.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              labels.previewState(stateKey),
              style = MaterialTheme.typography.labelSmall,
              color = if (selected) palette.primaryText else palette.mutedText,
              maxLines = 1,
            )
          }
        }
      }

      Spacer(Modifier.height(16.dp))

      // 8 Body tones
      LookSectionHeader(labels.toneLabel, palette.primaryText)
      Spacer(Modifier.height(8.dp))
      FlowRow(
        modifier = Modifier
          .fillMaxWidth()
          .selectableGroup()
          .semantics { contentDescription = labels.toneLabel },
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        ADMIRAL_TONES.forEach { key ->
          val rgb = resolveAdmiralStarRgb(key)
          val color = Color(rgb[0], rgb[1], rgb[2])
          val selected = key == tone
          Box(
            Modifier
              .size(36.dp)
              .selectable(selected = selected, enabled = !saving, role = Role.RadioButton) {
                picked = true
                tone = key
              }
              .semantics { contentDescription = labels.tone(key) },
            contentAlignment = Alignment.Center,
          ) {
            Box(
              Modifier
                .size(26.dp)
                .then(if (selected) Modifier.border(2.dp, palette.primaryText, CircleShape) else Modifier)
                .padding(if (selected) 4.dp else 0.dp)
                .background(color, CircleShape),
            )
          }
        }
      }

      Spacer(Modifier.height(16.dp))

      // 5 Hats
      LookSectionHeader(labels.hatLabel, palette.primaryText)
      Spacer(Modifier.height(6.dp))
      OptionChipFlow(
        options = ADMIRAL_HATS,
        selected = hat,
        enabled = !saving,
        label = labels::hat,
        onSelect = {
          picked = true
          hat = it
        },
      )

      Spacer(Modifier.height(14.dp))

      // 5 Capes
      LookSectionHeader(labels.capeLabel, palette.primaryText)
      Spacer(Modifier.height(6.dp))
      OptionChipFlow(
        options = ADMIRAL_CAPES,
        selected = cape,
        enabled = !saving,
        label = labels::cape,
        onSelect = {
          picked = true
          cape = it
        },
      )

      Spacer(Modifier.height(14.dp))

      // 4 Trails
      LookSectionHeader(labels.trailLabel, palette.primaryText)
      Spacer(Modifier.height(6.dp))
      OptionChipFlow(
        options = ADMIRAL_TRAILS,
        selected = trail,
        enabled = !saving,
        label = labels::trail,
        onSelect = {
          picked = true
          trail = it
        },
      )

      failure?.let {
        Spacer(Modifier.height(12.dp))
        Text(
          it,
          style = MaterialTheme.typography.bodySmall,
          color = palette.statusError,
          textAlign = TextAlign.Center,
          modifier = Modifier.fillMaxWidth().testTag("admiral-look-error"),
        )
      }

      Spacer(Modifier.height(18.dp))

      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedButton(
          onClick = onClose,
          enabled = !saving,
          border = BorderStroke(1.dp, palette.hairline),
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier.weight(1f).testTag("admiral-look-cancel"),
        ) { Text(labels.cancel) }
        Button(
          onClick = save,
          enabled = dirty && !saving,
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier.weight(1f).testTag("admiral-look-save"),
        ) { Text(labels.save) }
      }
      Spacer(Modifier.height(16.dp))
    }
  }
}

@Composable
private fun LookSectionHeader(title: String, color: Color) {
  Text(
    text = title,
    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
    color = color,
    modifier = Modifier.fillMaxWidth(),
  )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OptionChipFlow(
  options: List<String>,
  selected: String,
  enabled: Boolean,
  label: (String) -> String,
  onSelect: (String) -> Unit,
) {
  FlowRow(
    modifier = Modifier.fillMaxWidth().selectableGroup(),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    options.forEach { key ->
      FilterChip(
        selected = key == selected,
        onClick = { onSelect(key) },
        enabled = enabled,
        label = { Text(label(key), maxLines = 1) },
      )
    }
  }
}
