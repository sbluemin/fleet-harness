package com.dotobokuri.fleet.nativeapp.admiral

import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import org.json.JSONObject
import com.dotobokuri.fleet.nativeapp.profile.*
import com.dotobokuri.fleet.nativeapp.routines.*
import kotlinx.coroutines.CancellationException
import kotlin.math.roundToInt

private fun JSONObject.coordinateLabel(ko: Boolean) = listOf(
  str("model"), str("effort"), when (str("speed")) {
    "fast" -> ko.word("빠르게", "Fast")
    "ultrafast" -> ko.word("매우 빠르게", "Ultrafast")
    else -> ko.word("표준", "Standard")
  },
).joinToString(" · ")

internal fun coordinatePatch(model: String?, effort: String?, speed: String?) = JSONObject().apply {
  put("model", model ?: JSONObject.NULL)
  put("effort", effort ?: JSONObject.NULL)
  if (model != null && speed != null) put("speed", speed)
}

@Composable
internal fun ToolsSheet(store: AdmiralStore, close: () -> Unit, openLook: () -> Unit, clear: () -> Unit) {
  val ko = isAppKorean()
  val lookLabels = remember(ko) { AdmiralLookLabels(ko) }
  val state = store.state
  val settings = state.details
  val current = settings.optJSONObject("coordinates")
  val defaults = settings.optJSONObject("defaults")
  val run = state.run
  val routines = settings.rows("routines").mapNotNull { RoutinesWire.decodeRoutine(it) }
  val strings = RoutinesStrings(ko)
  val idle = store.pending == null
  var edit by remember { mutableStateOf(false) }
  var roster by remember { mutableStateOf<List<ProfileModelGroup>?>(null) }
  var attempt by remember { mutableIntStateOf(0) }
  var failed by remember { mutableStateOf(false) }
  LaunchedEffect(store, attempt) {
    failed = false
    try {
      roster = ProfileApi(store.session).loadModelRoster("agent")
      failed = roster.isNullOrEmpty()
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    }
  }

  val modelTitle = ko.word("모델 · 강도 · 속도", "Model, effort and speed")
  val levels = listOf(
    Triple("attention_only", ko.word("결정·실패만", "Decisions and failures"),
      ko.word("질문, 차단, 검토 대기, 실패와 중단을 알려요", "Questions, blockers, reviews and failed or stopped work")),
    Triple("outcomes", ko.word("완료·결정", "Outcomes and decisions"),
      ko.word("위임이나 목표의 완료와 취소도 알려요", "Also report completions and cancellations")),
    Triple("milestones", ko.word("주요 진행", "Milestones"),
      ko.word("사령관 응답, 결과물, 기준 달성, 전체 미션 완료도 알려요",
        "Also report Commodore updates, results, met criteria and completion of all missions")),
    Triple("detailed", ko.word("세부 진행", "Detailed progress"),
      ko.word("개별 미션 완료와 목표 생성·착수도 알려요", "Also report each mission completed and each Objective created or started")),
  )
  val level = settings.str("reportLevel").ifBlank { "milestones" }
  AdmiralSheet(ko.word("제독 도구", "Admiral tools"), store, close) {
    item {
      Surface(
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
      ) {
        Row(
          Modifier
            .fillMaxWidth()
            .clickable(onClick = openLook)
            .padding(horizontal = 12.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          AdmiralAvatarView(
            style = state.style,
            state = state.status,
            activity = state.activityStep,
            attentionTone = state.attentionTone,
            sizeDp = 44.dp,
          )
          Column(Modifier.weight(1f)) {
            Text(lookLabels.title, fontWeight = FontWeight.SemiBold)
            Text(
              listOf(
                lookLabels.tone(state.style.tone),
                lookLabels.hat(state.style.hat),
                lookLabels.cape(state.style.cape),
              ).joinToString(" · "),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          Icon(Icons.Rounded.ChevronRight, lookLabels.title, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
    }
    item {
      Column {
        SectionTitle(ko.word("자동 보고 수준", "Automatic reports"))
        levels.forEach { (id, label, detail) ->
          Row(Modifier.fillMaxWidth().clickable(enabled = idle && level != id) {
            store.change(ConsoleRoute.ADMIRAL_REPORT_LEVEL, JSONObject().put("reportLevel", id))
          }, verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
              Text(label)
              Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            RadioButton(level == id, onClick = null, modifier = Modifier.padding(12.dp))
          }
        }
      }
    }
    item {
      Column {
        SectionTitle(modelTitle)
        Row(Modifier.fillMaxWidth().clickable(enabled = idle && defaults != null && roster != null) { edit = true }
          .heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
          Text((current ?: defaults)?.coordinateLabel(ko) ?: strings.loading, Modifier.weight(1f))
          Icon(Icons.Rounded.ChevronRight, ko.word("모델 변경", "Change model"), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (failed) TextButton(onClick = { attempt++ }) { Text(ko.word("모델 목록 다시 불러오기", "Reload models")) }
        if (current != null) TextButton(enabled = idle, onClick = {
          store.change(ConsoleRoute.ADMIRAL_COORDINATES, coordinatePatch(null, null, null))
        }) { Text(ko.word("기본값 복원", "Restore defaults")) }
      }
    }
    item { ContextGauge(run.optJSONObject("context"), store.feed.entries.isNotEmpty()) }
    item { SectionTitle(strings.title) }
    if (routines.isEmpty()) item {
      Text(ko.word("제독에게 정기적으로 할 일을 요청해 보세요.", "Ask your Admiral to schedule a recurring check."))
    }
    items(routines, key = { it.id }) { routine ->
      val zone = run.str("routineTimeZone")
      val next = run.optJSONObject("routineNextRuns")?.optLong(routine.id)?.takeIf { it > 0 }
      var confirm by remember(routine) { mutableStateOf(false) }
      Surface(shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Text(routine.name, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
            Switch(routine.enabled, onCheckedChange = { value ->
              store.change(ConsoleRoute.ADMIRAL_ROUTINE_TOGGLE, JSONObject().put("routineId", routine.id).put("enabled", value))
            }, enabled = idle)
          }
          Text(routine.task, style = MaterialTheme.typography.bodyMedium)
          Text(RoutinesFormatter.scheduleWord(routine, strings, zone), style = MaterialTheme.typography.bodySmall)
          if (next != null && routine.enabled) Text(
            strings.nextRunLabel + " · " + RoutinesFormatter.timeWord(next, strings, zone) + " " + zone,
            style = MaterialTheme.typography.bodySmall,
          )
          Row {
            TextButton(enabled = idle && routine.enabled, onClick = {
              store.send(strings.runNowPrompt(routine))
              close()
            }) { Text(strings.runNow) }
            TextButton(enabled = idle, onClick = { confirm = true }) {
              Text(strings.remove, color = MaterialTheme.colorScheme.error)
            }
          }
        }
      }
      if (confirm) FleetAlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text(routine.name) },
        text = { Text(ko.word("이 루틴을 삭제할까요? 되돌릴 수 없어요.", "Delete this routine? This cannot be undone.")) },
        confirmButton = { TextButton(enabled = idle, onClick = {
          confirm = false
          store.change(ConsoleRoute.ADMIRAL_ROUTINE_REMOVE, JSONObject().put("routineId", routine.id))
        }) { Text(strings.remove, color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text(ko.word("취소", "Cancel")) } },
      )
    }
    item {
      TextButton(onClick = clear, enabled = idle, modifier = Modifier.fillMaxWidth()) {
        Text(ko.word("대화 기록 지우기", "Clear conversation"), color = MaterialTheme.colorScheme.error)
      }
    }
  }

  if (edit) ProfileModelPickerDialog(
    title = modelTitle, groups = roster.orEmpty(),
    currentModel = current?.str("model"), currentEffort = current?.str("effort"),
    currentSpeed = current?.str("speed")?.ifEmpty { "standard" },
    fallbackLabel = defaults?.coordinateLabel(ko).orEmpty(), resetTitle = ko.word("기본값 복원", "Restore defaults"),
    strings = ProfileStrings(ko.word("ko", "en")), isSaving = !idle,
    onDismiss = { edit = false },
    onApply = { model, effort, speed ->
      edit = false
      store.change(ConsoleRoute.ADMIRAL_COORDINATES, coordinatePatch(model, effort, speed))
    },
  )
}

@Composable
private fun ContextGauge(context: JSONObject?, talked: Boolean) {
  val ko = isAppKorean()
  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    SectionTitle(ko.word("컨텍스트 사용량", "Context usage"))
    val window = context?.optLong("window") ?: 0L
    if (context == null || window <= 0L) {
      Text(if (talked) ko.word("다음 응답이 끝나면 사용량이 표시돼요.", "Usage appears after the next response.")
        else ko.word("대화를 시작하면 사용량이 표시돼요.", "Usage appears once you start talking."), style = MaterialTheme.typography.bodySmall)
    } else {
      val used = context.optLong("inputTokens")
      val ratio = (used.toFloat() / window).coerceIn(0f, 1f)
      Text("${(ratio * 100).roundToInt()}%  ·  $used / $window " + ko.word("토큰", "tokens"))
      LinearProgressIndicator(progress = { ratio }, modifier = Modifier.fillMaxWidth())
      if (context.has("compactAt")) {
        val percent = (100.0 * context.optLong("compactAt") / window).roundToInt()
        Text(ko.word("$percent%에 도달하면 대화를 압축해요.", "Context compacts at $percent%."),
          style = MaterialTheme.typography.bodySmall)
      }
    }
  }
}
