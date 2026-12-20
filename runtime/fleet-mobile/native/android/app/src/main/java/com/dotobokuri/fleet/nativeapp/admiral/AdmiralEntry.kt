package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.delay
import androidx.compose.animation.Crossfade
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import com.dotobokuri.fleet.nativeapp.conversation.conversationAccent
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme

internal class AdmiralNavigation(
  val store: AdmiralStore,
  val open: () -> Unit,
  val commodore: (String) -> Unit,
  val taskforce: (String) -> Unit,
  val objective: (String, String) -> Unit,
)

internal fun Boolean.word(ko: String, en: String) = if (this) ko else en

@Composable
internal fun AdmiralSetting(store: AdmiralStore) {
  val ko = isAppKorean()
  val state = store.state
  Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface) {
    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
      AdmiralAvatarView(
        style = state.style,
        state = state.status,
        activity = state.activityStep,
        attentionTone = state.attentionTone,
        sizeDp = 42.dp,
      )
      Column(Modifier.weight(1f)) {
        Text(ko.word("제독 · 실험 기능", "Admiral · Experimental"), fontWeight = FontWeight.SemiBold)
        Text(ko.word("이 콘솔의 사령관에게 일을 맡기고 보고를 한곳에서 받아요.", "Delegate work and review reports across this console."),
          style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (store.settingError) TextButton(onClick = store::refresh) {
          Text(ko.word("설정을 다시 불러오기", "Reload settings"))
        }
      }
      Switch(checked = store.enabled == true, onCheckedChange = store::toggle,
        enabled = store.enabled != null && !store.saving && store.session.isValid)
    }
  }
}

@Composable
internal fun Starlight(tone: String, sizeDp: Dp) {
  val tint = conversationAccent(tone, true).button
  val shade = conversationAccent(tone, false).bubble
  Canvas(Modifier.size(sizeDp)) {
    val unit = size.minDimension / 100f
    fun point(x: Float, y: Float) = Offset(x * unit, y * unit)
    drawCircle(Brush.radialGradient(listOf(tint.copy(.5f), tint.copy(0f))), radius = 50 * unit)
    fun star(x: Float, y: Float, r: Float, brush: Brush) {
      drawPath(Path().apply {
        moveTo(x * unit, (y - r) * unit)
        for ((a, b) in listOf(1 to -1, 1 to 1, -1 to 1, -1 to -1)) {
          val cx = (x + a * r * .27f) * unit
          val cy = (y + b * r * .27f) * unit
          if (a != b) quadraticTo(cx, cy, (x + a * r) * unit, y * unit)
          else quadraticTo(cx, cy, x * unit, (y + b * r) * unit)
        }
        close()
      }, brush)
    }
    star(48f, 53f, 45f, Brush.linearGradient(listOf(Color.White, tint, shade), point(25f, 20f), point(68f, 82f)))
    star(81f, 19f, 14f, Brush.linearGradient(listOf(tint, shade)))
    star(15f, 79f, 9f, Brush.linearGradient(listOf(tint, shade)))
    for (x in listOf(41f, 55f)) {
      drawCircle(Color(0xff342936), 3.4f * unit, point(x, 52f))
      drawCircle(Color.White, unit, point(x + .6f, 51f))
    }
  }
}

internal fun AdmiralState.subtitle(ko: Boolean) = when (status) {
  "working" -> ko.word("진행 중", "Working")
  "attention" -> if (star.str("reason") == "admiral_turn_error" || phase == "error") {
    ko.word("응답 오류", "Response error")
  } else {
    ko.word("확인 필요", "Needs attention")
  }
  "complete" -> ko.word("보고 완료", "Report ready")
  else -> ko.word("대기 중", "Ready")
}

@Composable
internal fun StatusDot(state: AdmiralState) {
  val color = when (state.status) {
    "working" -> MaterialTheme.colorScheme.primary
    "attention" -> MaterialTheme.colorScheme.error
    "complete" -> if (LocalFleetDarkTheme.current) Color(0xff69dfb2) else Color(0xff007951)
    else -> MaterialTheme.colorScheme.outline
  }
  val count = state.star.optInt("attentionCount")
  if (count > 0) Badge(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError) {
    Text(count.toString())
  }
  else Box(Modifier.size(9.dp).background(color, RoundedCornerShape(50)))
}

internal fun LazyListScope.admiralEntry(nav: AdmiralNavigation?) {
  // Keep the same first key while settings load so the list cannot anchor to a row below Admiral.
  item(key = "__admiral__") {
    if (nav == null) {
      Spacer(Modifier.height(4.dp))
      return@item
    }
    val ko = isAppKorean()
    val state = nav.store.state
    val tint = conversationAccent(state.tone, LocalFleetDarkTheme.current).button
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
      .background(Brush.horizontalGradient(listOf(tint.copy(.18f), tint.copy(.05f))), RoundedCornerShape(22.dp))
      .clickable(onClick = nav.open).padding(12.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      AdmiralAvatarView(
        style = state.style,
        state = state.status,
        activity = state.activityStep,
        attentionTone = state.attentionTone,
        sizeDp = 46.dp,
      )
      Column(Modifier.weight(1f)) {
        Text(ko.word("제독", "Admiral"), style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
        Text(state.subtitle(ko), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      StatusDot(state)
      Icon(Icons.Rounded.ChevronRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

@Composable
internal fun AdmiralWelcome(
  store: AdmiralStore,
  reducedMotion: Boolean,
  modifier: Modifier,
  onEditLook: (() -> Unit)? = null,
) {
  val ko = isAppKorean()
  val state = store.state
  val prompts = remember(ko) {
    if (ko) listOf(
      "알맞은 사령관을 찾아 일을 나눠 맡겨 드려요" to "알맞은 사령관에게 이 작업을 위임하고 진행 상황을 알려 줘. ",
      "여럿이 필요한 일은 태스크포스로 조율해요" to "여러 사령관이 함께 다뤄야 하는 일이라 태스크포스로 조율해 줘. ",
      "결정할 질문을 한곳에 모아 드려요" to "지금 확인이나 결정이 필요한 사령관 요청을 정리해 줘",
      "진행 중인 일과 완료 보고를 챙겨 드려요" to "진행 중인 위임과 목표 상태를 한눈에 요약해 줘",
      "반복할 일은 루틴으로 챙겨 드려요" to "평일 오전 9시마다 함대 진행 상황을 점검하는 루틴을 만들어 줘",
    ) else listOf(
      "I can find the right Commodore for the job" to "Delegate this to the right Commodore and keep me updated. ",
      "I can bring a TaskForce together" to "Coordinate a TaskForce across Commodores for this. ",
      "I gather decisions in one place" to "Summarize any questions or decisions waiting on me",
      "I track work and summarize progress" to "Give me a quick overview of everything in progress",
      "I can schedule recurring checks" to "Set up a weekday 9am routine to check fleet progress",
    )
  }
  var index by remember(reducedMotion) { mutableIntStateOf(0) }
  LaunchedEffect(reducedMotion) {
    if (!reducedMotion) while (true) {
      delay(4200)
      index = (index + 1) % prompts.size
    }
  }
  Column(modifier.verticalScroll(rememberScrollState()).padding(20.dp),
    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
    Crossfade(index, label = "thought") { i ->
      Surface(onClick = { store.fill(prompts[i].second) }, shape = RoundedCornerShape(22.dp, 22.dp, 22.dp, 5.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh, contentColor = MaterialTheme.colorScheme.onSurface) {
        Text(prompts[i].first, Modifier.padding(16.dp), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
      }
    }
    val lookLabel = ko.word("제독 외형 꾸미기", "Customize Admiral look")
    Box(
      modifier = Modifier
        .padding(vertical = 4.dp)
        .clip(CircleShape)
        .then(
          if (onEditLook != null) {
            Modifier
              .clickable(role = Role.Button, onClick = onEditLook)
              .semantics { contentDescription = lookLabel }
          } else {
            Modifier
          },
        ),
      contentAlignment = Alignment.Center,
    ) {
      AdmiralAvatarView(
        style = state.style,
        state = state.status,
        activity = state.activityStep,
        attentionTone = state.attentionTone,
        sizeDp = 124.dp,
        reducedMotion = reducedMotion,
      )
    }
    Text(ko.word("제독을 만나보세요", "Meet your Admiral"), style = MaterialTheme.typography.headlineSmall,
      fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
    Text(ko.word("요청을 맡기고 진행 상황과 결정을\n한곳에서 확인하세요.", "Delegate work and follow progress and decisions in one place."),
      Modifier.padding(12.dp), textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}
