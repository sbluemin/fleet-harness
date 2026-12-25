package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.ui.platform.LocalDensity
import com.dotobokuri.fleet.nativeapp.ui.KeepTextSize
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.profile.ProfileApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * The 「Edit」 sheet of the commodore detail screen — 6272638ac `CommodoreAliasSheet` with its
 * `MongleAvatarPicker`: one alias field, then the shape grid (promoted three above the plain fifteen),
 * the eight tone dots and the preview states acting on the large face. Cancel keeps every stored value;
 * Save writes the alias first and the look second, like the web.
 */
internal class CommodoreLookLabels(val korean: Boolean) {
  val title: String get() = if (korean) "이름·모양 바꾸기" else "Name and look"
  val shape: String get() = if (korean) "모양" else "Shape"
  val reroll: String get() = if (korean) "다시 뽑기" else "Draw again"
  val reset: String get() = if (korean) "처음 값으로" else "Back to first"
  val preview: String get() = if (korean) "미리보기" else "Preview"
  val baseGroup: String get() = if (korean) "캐릭터" else "Character"
  val toneGroup: String get() = if (korean) "색" else "Color"
  val promotedGroup: String get() = if (korean) "진급 사령관" else "Promoted commodores"
  val toneLocked: String get() = if (korean) "시그니처 색으로 고정" else "Locked to the signature color"
  val cancel: String get() = if (korean) "취소" else "Cancel"
  val save: String get() = if (korean) "저장" else "Save"
  val aliasSaved: String get() = if (korean) "별칭을 저장했어요" else "Alias saved"
  val aliasCleared: String get() = if (korean) "별칭을 지웠어요" else "Alias cleared"
  val changesSaved: String get() = if (korean) "변경 사항을 저장했어요" else "Changes saved"
  val lookApplied: String get() = if (korean) "적용했어요" else "Applied"
  val undo: String get() = if (korean) "되돌리기" else "Undo"
  val undoFailed: String get() = if (korean) "이전 모습으로 되돌리지 못했어요." else "Couldn't restore the previous look."
  val lookUnavailable: String get() = if (korean) "저장된 모양을 불러오지 못했어요." else "Couldn't load the saved look."
  val retry: String get() = if (korean) "다시 시도" else "Retry"
  val voiceNextTurn: String get() = if (korean) "다음 턴부터 새 세션으로 답해요" else "Replies start a fresh session from the next turn"
  val nameFailed: String get() = if (korean) "이름을 저장하지 못했어요. 다시 시도해 주세요." else "Couldn't save the name. Try again."
  val lookFailed: String get() = if (korean) "모양을 저장하지 못했어요. 다시 시도해 주세요." else "Couldn't save the look. Try again."
  val lookFailedAfterName: String
    get() = if (korean) "이름은 저장했지만 모양은 저장하지 못했어요. 다시 시도해 주세요." else "The name was saved, but the look wasn't. Try again."

  fun aliasInput(name: String): String = if (korean) "$name 사령관 별칭" else "Commodore alias for $name"

  fun state(key: String): String = when (key) {
    "running" -> if (korean) "진행 중" else "Working"
    "awaiting" -> if (korean) "답을 기다림" else "Waiting"
    "unseen" -> if (korean) "새 답" else "New reply"
    "ended" -> if (korean) "끝남" else "Ended"
    else -> if (korean) "대기 중" else "Idle"
  }

  fun tone(key: String): String = when (key) {
    "crimson" -> if (korean) "다홍" else "Crimson"
    "amber" -> if (korean) "호박" else "Amber"
    "moss" -> if (korean) "이끼" else "Moss"
    "teal" -> if (korean) "청록" else "Teal"
    "cerulean" -> if (korean) "하늘" else "Sky"
    "indigo" -> if (korean) "남색" else "Indigo"
    "plum" -> if (korean) "자두" else "Plum"
    else -> if (korean) "장미" else "Rose"
  }

  fun base(id: Int): String = MONGLE_BASE_NAMES[id]?.let { if (korean) it.first else it.second } ?: "$id"
}

/** `MONGLE_BASES` / `PROMOTED_BASES` names of runtime/fleet-protocol avatars.ts (ko, en). */
private val MONGLE_BASE_NAMES: Map<Int, Pair<String, String>> = mapOf(
  1 to ("몽이" to "Puff"), 2 to ("구름이" to "Cloud"), 3 to ("떡이" to "Mochi"), 4 to ("콩이" to "Bean"),
  5 to ("방울이" to "Drop"), 6 to ("꽃이" to "Blossom"), 7 to ("돌이" to "Pebble"), 8 to ("사탕이" to "Candy"),
  9 to ("알이" to "Egg"), 10 to ("만두" to "Dumpling"), 11 to ("솜이" to "Fluff"), 12 to ("젤리" to "Jelly"),
  13 to ("찰떡" to "Chewy"), 14 to ("콩콩" to "Beanie"), 15 to ("꽃잎" to "Petal"),
  16 to ("토리" to "Tori"), 17 to ("보리" to "Bori"), 18 to ("도리" to "Dori"),
)

/** `IDENTITY_TONES` order of the tone dots. */
internal val COMMODORE_LOOK_TONES = listOf("crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose")
private val PREVIEW_STATES = listOf("running", "awaiting", "unseen", "idle", "ended")
internal const val COMMODORE_ALIAS_MAX_LENGTH = 40

/** `clampCommodoreAlias`: the alias is limited in code points, not UTF-16 units. */
internal fun clampCommodoreAlias(value: String): String {
  val count = value.codePointCount(0, value.length)
  return if (count <= COMMODORE_ALIAS_MAX_LENGTH) value else value.substring(0, value.offsetByCodePoints(0, COMMODORE_ALIAS_MAX_LENGTH))
}

/** A promoted (quaker) commodore answers in its own voice; switching voice starts a fresh session. */
private fun voiceOf(base: Int, plainCount: Int): Int? = base.takeIf { it > plainCount }

/** What Save has to write, from the field and the picker against the stored values. */
internal data class CommodoreIdentityPlan(
  /** The alias to store, or null to clear it. Meaningful only when [nameChanged]. */
  val alias: String?,
  val nameChanged: Boolean,
  val base: Int,
  val tone: String?,
  val lookChanged: Boolean,
) {
  val dirty: Boolean get() = nameChanged || lookChanged
}

internal fun commodoreIdentityPlan(
  input: String,
  storedAlias: String?,
  base: Int,
  tone: String?,
  stored: AvatarLook,
): CommodoreIdentityPlan {
  val next = clampCommodoreAlias(input).trim().takeIf { it.isNotEmpty() }
  val current = storedAlias?.trim()?.takeIf { it.isNotEmpty() }
  return CommodoreIdentityPlan(
    alias = next,
    nameChanged = next != current,
    base = base,
    tone = tone,
    lookChanged = base != stored.base || tone != stored.tone,
  )
}

internal sealed interface CommodoreIdentitySaveResult {
  data class Saved(val plan: CommodoreIdentityPlan) : CommodoreIdentitySaveResult
  /** Nothing was written. */
  data object NameFailed : CommodoreIdentitySaveResult
  /** The look was not written; [nameSaved] says whether the alias already was. */
  data class LookFailed(val nameSaved: Boolean) : CommodoreIdentitySaveResult
}

/** Alias first, then the look — a failed alias writes nothing more, a failed look keeps the saved alias. */
internal suspend fun saveCommodoreIdentity(
  plan: CommodoreIdentityPlan,
  saveAlias: suspend (String?) -> Unit,
  saveLook: suspend (Int, String?) -> Unit,
): CommodoreIdentitySaveResult {
  if (plan.nameChanged) {
    try {
      saveAlias(plan.alias)
    } catch (e: CancellationException) {
      throw e
    } catch (_: Throwable) {
      return CommodoreIdentitySaveResult.NameFailed
    }
  }
  if (plan.lookChanged) {
    try {
      saveLook(plan.base, plan.tone)
    } catch (e: CancellationException) {
      throw e
    } catch (_: Throwable) {
      return CommodoreIdentitySaveResult.LookFailed(nameSaved = plan.nameChanged)
    }
  }
  return CommodoreIdentitySaveResult.Saved(plan)
}

/**
 * [storedAlias] is the alias the state read returned. The look is read fresh from the avatar book when
 * the sheet opens: until it answers, [shownLook] (the roster's face) only fills the preview and the
 * picker stays locked, so a fallback face is never written over a stored look. [onSaved] receives the
 * stored alias (null when cleared) after a successful or partly successful save.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CommodoreLookSheet(
  session: ConsoleSessionHandle,
  commodoreId: String,
  name: String,
  storedAlias: String?,
  shownLook: AvatarLook,
  labels: CommodoreLookLabels,
  onSaved: (alias: String?) -> Unit,
  onLookApplied: ((previousLook: AvatarLook, appliedLook: AvatarLook) -> Unit)? = null,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  val spec = remember(context) { MongleSharedRenderer.getInstance(context).spec }
  val palette = rememberHomePalette()
  val scope = rememberCoroutineScope()
  // The baseline moves when part of a save lands, so a retry only resends what is still unsaved.
  var aliasBaseline by remember { mutableStateOf(storedAlias) }
  var lookBaseline by remember { mutableStateOf<AvatarLook?>(null) }
  var lookUnavailable by remember { mutableStateOf(false) }
  var lookAttempt by remember { mutableIntStateOf(0) }
  var input by rememberSaveable { mutableStateOf(storedAlias.orEmpty()) }
  var base by rememberSaveable { mutableStateOf(shownLook.base) }
  var tone by rememberSaveable { mutableStateOf(shownLook.tone) }
  // Set by the first pick, so a book that answers later (or a rotation) never replaces the person's choice.
  var picked by rememberSaveable { mutableStateOf(false) }
  var preview by rememberSaveable { mutableStateOf("idle") }
  var saving by remember { mutableStateOf(false) }
  var failure by remember { mutableStateOf<String?>(null) }
  val busy by rememberUpdatedState(saving)
  val sheetState = rememberModalBottomSheetState(
    skipPartiallyExpanded = true,
    confirmValueChange = { it != SheetValue.Hidden || !busy },
  )
  val previewKey = MongleSpec.commodoreAvatarKey(commodoreId)
  LaunchedEffect(lookAttempt) {
    lookUnavailable = false
    try {
      val book = session.readAvatarBook()
      val stored = spec.resolveCommodoreLook(commodoreId, book).copy(origin = book[previewKey]?.origin)
      lookBaseline = stored
      if (!picked) {
        base = stored.base
        tone = stored.tone
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Throwable) {
      lookUnavailable = true
    }
  }
  val lookReady = lookBaseline != null
  // Before the book answers there is no look to compare with, so nothing about the look is written.
  val plan = commodoreIdentityPlan(input, aliasBaseline, base, tone, lookBaseline ?: AvatarLook(base, tone))
  val promoted = base > spec.plainCount
  val pickable = lookReady && !saving
  fun pick(nextBase: Int, nextTone: String?) {
    picked = true
    base = nextBase
    tone = nextTone
  }

  val save: () -> Unit = save@{
    if (saving) return@save
    if (!plan.dirty) {
      onClose()
      return@save
    }
    saving = true
    failure = null
    val before = lookBaseline
    val voiceChanged = plan.lookChanged && before != null &&
      voiceOf(before.base, spec.plainCount) != voiceOf(plan.base, spec.plainCount)
    scope.launch {
      val language = if (labels.korean) "ko" else "en"
      val result = saveCommodoreIdentity(
        plan,
        saveAlias = { alias -> ProfileApi(session).updateAlias(commodoreId, alias, language) },
        saveLook = { nextBase, nextTone -> session.setCommodoreLook(commodoreId, nextBase, nextTone) },
      )
      saving = false
      when (result) {
        is CommodoreIdentitySaveResult.Saved -> {
          if (plan.nameChanged) onSaved(plan.alias)
          if (plan.lookChanged && before != null && onLookApplied != null) {
            onLookApplied(before, AvatarLook(plan.base, plan.tone))
          } else {
            // Only a name-only save speaks of the alias; any look change is "changes saved".
            val message = when {
              voiceChanged -> labels.voiceNextTurn
              plan.lookChanged -> labels.changesSaved
              plan.alias == null -> labels.aliasCleared
              else -> labels.aliasSaved
            }
            Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
          }
          onClose()
        }
        CommodoreIdentitySaveResult.NameFailed -> failure = labels.nameFailed
        is CommodoreIdentitySaveResult.LookFailed -> {
          if (result.nameSaved) {
            aliasBaseline = plan.alias
            onSaved(plan.alias)
            failure = labels.lookFailedAfterName
          } else {
            failure = labels.lookFailed
          }
        }
      }
    }
  }

  val density = LocalDensity.current
  ModalBottomSheet(
    onDismissRequest = { if (!saving) onClose() },
    sheetState = sheetState,
    containerColor = palette.canvas,
    modifier = Modifier.testTag("commodore-look-sheet"),
  ) {
    KeepTextSize(density) {
    Column(
      Modifier
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = 20.dp)
        .navigationBarsPadding(),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Text(
        text = labels.title,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        color = palette.primaryText,
      )
      Spacer(Modifier.height(16.dp))
      // The large face acts the chosen shape, color and preview state; the grid below always idles.
      Box(Modifier.size(88.dp).semantics { contentDescription = labels.base(base) }) {
        MongleAvatarView(
          commodoreId = commodoreId,
          avatarLooks = mapOf(previewKey to AvatarLook(base, if (promoted) null else tone)),
          runPhase = null,
          runStep = null,
          fallbackInitial = name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
          size = 88.dp,
          previewState = preview,
        )
      }
      Spacer(Modifier.height(16.dp))
      OutlinedTextField(
        value = input,
        onValueChange = { input = clampCommodoreAlias(it) },
        placeholder = { Text(name) },
        singleLine = true,
        enabled = !saving,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { save() }),
        modifier = Modifier
          .fillMaxWidth()
          .semantics { contentDescription = labels.aliasInput(name) }
          .testTag("commodore-look-alias"),
      )
      Spacer(Modifier.height(20.dp))
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
          labels.shape,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          modifier = Modifier.weight(1f),
        )
        TextButton(
          onClick = { pick((1..spec.plainCount).filter { it != base }.random(), tone) },
          enabled = pickable,
        ) { Text(labels.reroll) }
        TextButton(
          onClick = {
            pick(
              lookBaseline?.origin?.takeIf { it in 1..spec.plainCount }
                ?: MongleSpec.fallbackMongleBase(previewKey, spec.plainCount),
              null,
            )
          },
          enabled = pickable,
        ) { Text(labels.reset) }
      }
      val promotedIds = spec.presets.map { it.id }.filter { it > spec.plainCount }
      if (promotedIds.isNotEmpty()) {
        Text(
          labels.promotedGroup,
          style = MaterialTheme.typography.labelMedium,
          color = palette.secondaryText,
          modifier = Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 6.dp),
        )
        BaseRow(promotedIds, base, null, commodoreId, labels, previewKey, !pickable, palette) { pick(it, null) }
        Spacer(Modifier.height(10.dp))
      }
      Text(
        labels.baseGroup,
        style = MaterialTheme.typography.labelMedium,
        color = palette.secondaryText,
        modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
      )
      (1..spec.plainCount).chunked(5).forEach { row ->
        BaseRow(row, base, if (promoted) null else tone, commodoreId, labels, previewKey, !pickable, palette) { pick(it, tone) }
        Spacer(Modifier.height(6.dp))
      }
      Spacer(Modifier.height(10.dp))
      val shownTone = if (promoted) spec.preset(base).tone else tone ?: spec.preset(base).tone
      Row(
        Modifier
          .fillMaxWidth()
          .selectableGroup()
          .semantics { contentDescription = labels.toneGroup },
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        COMMODORE_LOOK_TONES.forEach { key ->
          val rgb = spec.vivid[key]
          val color = if (rgb != null && rgb.size >= 3) Color(rgb[0], rgb[1], rgb[2]) else palette.mutedText
          val selected = key == shownTone
          Box(
            Modifier
              .size(36.dp)
              .alpha(if (promoted) 0.35f else 1f)
              .selectable(selected = selected, enabled = !promoted && pickable, role = Role.RadioButton) { pick(base, key) }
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
      if (promoted) {
        Text(
          labels.toneLocked,
          style = MaterialTheme.typography.labelSmall,
          color = palette.mutedText,
          modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
        )
      }
      Spacer(Modifier.height(14.dp))
      Row(
        Modifier.fillMaxWidth().selectableGroup(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(labels.preview, style = MaterialTheme.typography.labelMedium, color = palette.secondaryText)
        PREVIEW_STATES.forEach { key ->
          val selected = key == preview
          Box(
            Modifier
              .heightIn(min = 32.dp)
              .background(if (selected) palette.selectedRowBg else Color.Transparent, CircleShape)
              .selectable(selected = selected, role = Role.RadioButton) { preview = key }
              .padding(horizontal = 8.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              labels.state(key),
              style = MaterialTheme.typography.labelSmall,
              color = if (selected) palette.primaryText else palette.mutedText,
              maxLines = 1,
            )
          }
        }
      }
      if (lookUnavailable) {
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
          Text(
            labels.lookUnavailable,
            style = MaterialTheme.typography.bodySmall,
            color = palette.statusError,
            modifier = Modifier.weight(1f),
          )
          TextButton(onClick = { lookAttempt += 1 }) { Text(labels.retry) }
        }
      }
      failure?.let {
        Spacer(Modifier.height(12.dp))
        Text(
          it,
          style = MaterialTheme.typography.bodySmall,
          color = palette.statusError,
          textAlign = TextAlign.Center,
          modifier = Modifier.fillMaxWidth().testTag("commodore-look-error"),
        )
      }
      Spacer(Modifier.height(16.dp))
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedButton(
          onClick = onClose,
          enabled = !saving,
          border = BorderStroke(1.dp, palette.hairline),
          modifier = Modifier.weight(1f).testTag("commodore-look-cancel"),
        ) { Text(labels.cancel) }
        Button(
          onClick = save,
          enabled = plan.dirty && !saving,
          modifier = Modifier.weight(1f).testTag("commodore-look-save"),
        ) { Text(labels.save) }
      }
      Spacer(Modifier.height(16.dp))
    }
    }
  }
}

@Composable
private fun BaseRow(
  ids: List<Int>,
  selectedBase: Int,
  tone: String?,
  commodoreId: String,
  labels: CommodoreLookLabels,
  key: String,
  saving: Boolean,
  palette: HomePalette,
  onBase: (Int) -> Unit,
) {
  Row(
    Modifier.fillMaxWidth().selectableGroup(),
    horizontalArrangement = Arrangement.SpaceEvenly,
  ) {
    ids.forEach { id ->
      val selected = id == selectedBase
      Box(
        Modifier
          .size(52.dp)
          .then(if (selected) Modifier.border(2.dp, palette.primaryText, CircleShape) else Modifier)
          .selectable(selected = selected, enabled = !saving, role = Role.RadioButton) { onBase(id) }
          .semantics { contentDescription = labels.base(id) },
        contentAlignment = Alignment.Center,
      ) {
        MongleAvatarView(
          commodoreId = commodoreId,
          avatarLooks = mapOf(key to AvatarLook(id, tone)),
          runPhase = null,
          runStep = null,
          fallbackInitial = labels.base(id).take(1),
          size = 40.dp,
        )
      }
    }
  }
}
