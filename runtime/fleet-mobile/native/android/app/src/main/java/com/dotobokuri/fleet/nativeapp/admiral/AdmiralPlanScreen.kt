package com.dotobokuri.fleet.nativeapp.admiral

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentDraftStrip
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.conversation.ConversationAccent
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor
import kotlinx.coroutines.delay

internal data class PlanCrewOption(
  val id: String,
  val isTaskforce: Boolean,
  val name: String,
) {
  val targetId: String get() = if (isTaskforce) TASKFORCE + id else id
}

private fun AdmiralNavigation.planCrewList(): List<PlanCrewOption> {
  val commodores = store.state.details.rows("commodores").map { row ->
    val id = row.str("commodoreId")
    PlanCrewOption(id = id, isTaskforce = false, name = crewName(id).ifBlank { row.str("alias").ifBlank { row.str("label") } })
  }
  val rooms = store.state.details.rows("taskforces").map { row ->
    val id = row.str("taskforceId")
    PlanCrewOption(id = id, isTaskforce = true, name = row.str("name").ifBlank { crewName(TASKFORCE + id) })
  }
  return (commodores + rooms).filter { it.id.isNotEmpty() }
}

private fun AdmiralNavigation.shipDisplayName(ship: AdmiralPlanShip, ko: Boolean): String =
  crewName(ship.targetId).ifBlank {
    if (ship.isTaskforce) ko.word("태스크포스", "TaskForce") else ko.word("사령관", "Commodore")
  }

internal fun planHeadingTitle(plan: AdmiralPlan, ko: Boolean): String =
  if (plan.name.isNotBlank()) "〈${plan.name}〉" else ko.word("작전 입안", "Operation plan")

private data class PreviewProposalTarget(
  val proposalId: String,
  val option: AdmiralPlanOption,
  val recommended: Boolean,
  val seenRev: Int,
)

@Composable
internal fun AdmiralPlanScreen(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  accent: ConversationAccent,
  reduced: Boolean,
) {
  val store = nav.store
  val state = store.state
  val ko = isAppKorean()
  val dark = LocalFleetDarkTheme.current
  val focus = LocalFocusManager.current
  val imageStrings = AttachmentStrings(rememberAppLocale())

  var selectedShipId by remember(plan.id) { mutableStateOf<String?>(null) }
  var previewTarget by remember(plan.id) { mutableStateOf<PreviewProposalTarget?>(null) }
  var journalOpen by remember(plan.id) { mutableStateOf(false) }
  var launchConfirmOpen by remember(plan.id) { mutableStateOf(false) }
  var closeConfirmOpen by remember(plan.id) { mutableStateOf(false) }
  var deck by remember(plan.id) { mutableStateOf(false) }

  // Close ship detail if the ship leaves the active lineup via live SSE update.
  LaunchedEffect(plan.ships, selectedShipId) {
    if (selectedShipId != null && plan.ships.none { it.id == selectedShipId }) {
      selectedShipId = null
    }
  }
  // Close proposal preview if the proposal changes or disappears.
  LaunchedEffect(plan.proposal?.id, previewTarget) {
    val activePreview = previewTarget
    if (activePreview != null && plan.proposal?.id != activePreview.proposalId) {
      previewTarget = null
    }
  }

  // System back leaves the planning screen back to chat without closing the server plan.
  BackHandler(enabled = selectedShipId == null && previewTarget == null && !journalOpen && !launchConfirmOpen && !closeConfirmOpen) {
    focus.clearFocus()
    store.leavePlanStage()
  }

  val crewList = remember(nav.crew, state.details) { nav.planCrewList() }
  val isTurning = state.phase == "turn"
  val sending = store.pending == ConsoleRoute.ADMIRAL_MESSAGE
  val hasPendingConsults = remember(plan.consults) { plan.consults.any { it.status == "pending" } }
  val needsWaitClock = store.planWaitingSince != null || isTurning || sending || hasPendingConsults

  var fallbackWaitStart by remember(plan.id) { mutableStateOf<Long?>(null) }
  var waitClockMs by remember(plan.id) { mutableLongStateOf(System.currentTimeMillis()) }
  LaunchedEffect(needsWaitClock, store.planWaitingSince) {
    if (!needsWaitClock) {
      fallbackWaitStart = null
      return@LaunchedEffect
    }
    if (store.planWaitingSince != null) {
      fallbackWaitStart = store.planWaitingSince
    } else if (fallbackWaitStart == null) {
      fallbackWaitStart = System.currentTimeMillis()
    }
    waitClockMs = System.currentTimeMillis()
    while (true) {
      delay(5_000L)
      waitClockMs = System.currentTimeMillis()
    }
  }

  val dialog = remember(
    plan,
    store.feed,
    isTurning,
    sending,
    store.planWaitingSince,
    fallbackWaitStart,
    waitClockMs,
    store.planError,
    crewList.size,
    ko,
  ) {
    computePlanDialogState(
      plan = plan,
      feed = store.feed,
      isTurning = isTurning,
      sending = sending,
      planWaitingSince = store.planWaitingSince,
      fallbackWaitStart = fallbackWaitStart,
      nowMs = waitClockMs,
      planError = store.planError,
      crewCount = crewList.size,
      ko = ko,
    )
  }

  val waves = remember(plan.ships) { plan.waves }
  val latestConsults = remember(plan.consults) { latestConsultsByCrew(plan.consults) }
  val options = plan.proposal?.options.orEmpty()

  BoxWithConstraints(
    Modifier
      .fillMaxSize()
      .background(chatPageColor(dark))
      .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
      .imePadding(),
    contentAlignment = Alignment.TopCenter,
  ) {
    val imeVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val availableHeightDp = maxHeight.value
    val isShortLandscape = availableHeightDp < PLAN_MIN_UNOBSCURED_HEIGHT_DP
    val canInlineLaunch = PlanLaunchGuard.canTriggerInlineLaunch(
      shipsCount = plan.ships.size,
      isPending = store.pending != null,
      imeVisible = imeVisible,
      availableHeightDp = availableHeightDp,
    )

    Column(
      Modifier
        .widthIn(max = 760.dp)
        .fillMaxSize()
        .padding(horizontal = 12.dp),
    ) {
      // Single-line header (< 대화로 · 〈작전 이름〉 · 일지 N), safe at 360dp narrow width.
      PlanTopHeader(
        title = planHeadingTitle(plan, ko),
        moveCount = plan.moves.size,
        onLeave = {
          focus.clearFocus()
          store.leavePlanStage()
        },
        onOpenJournal = {
          focus.clearFocus()
          journalOpen = true
        },
      )

      if (store.pending != null) {
        LinearProgressIndicator(
          modifier = Modifier.fillMaxWidth().padding(bottom = 4.dp),
          color = accent.button,
        )
      }

      // Main scrollable body — fleet by wave stays reachable even while keyboard is open.
      LazyColumn(
        modifier = Modifier.weight(1f).fillMaxWidth(),
        contentPadding = PaddingValues(top = 4.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        // 1. Aim / due / win summary (collapsed while IME is open so the fleet roster sits directly above the keyboard)
        if (!imeVisible && (plan.aim.isNotBlank() || !plan.due.isNullOrBlank() || !plan.win.isNullOrBlank())) {
          item(key = "aim-summary") {
            PlanAimCard(plan = plan, ko = ko)
          }
        }

        // 2. Inline error / warning banner
        dialog.errorMessage?.let { errorMsg ->
          item(key = "plan-error") {
            PlanErrorBanner(
              message = errorMsg,
              onRefresh = store::reload,
              onDismiss = { store.planError = null },
            )
          }
        }

        // 3. Admiral briefing / 4-stage waiting / no-commodores / empty-turn card
        val showBriefingCard =
          (crewList.isEmpty() && plan.ships.isEmpty()) ||
            dialog.admiralSpeech != null ||
            dialog.waiting != null
        if (showBriefingCard) {
          item(key = "admiral-briefing") {
            PlanBriefingCard(
              nav = nav,
              plan = plan,
              dialog = dialog,
              noCommodores = crewList.isEmpty() && plan.ships.isEmpty(),
              accent = accent,
              reduced = reduced,
              ko = ko,
            )
          }
        }

        // 4. Proposal options right below briefing so options are visible before scrolling to launch (2-step preview before apply)
        val proposal = plan.proposal
        if (proposal != null && options.isNotEmpty() && !imeVisible) {
          item(key = "options-hdr") {
            Text(
              text = ko.word("제독 제안", "Admiral options"),
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.Bold,
              modifier = Modifier.padding(top = 4.dp),
            )
          }
          items(options.size, key = { idx -> "opt-${proposal.id}-${options[idx].id}" }) { idx ->
            val opt = options[idx]
            PlanOptionCard(
              option = opt,
              recommended = idx == 0,
              accent = accent,
              ko = ko,
              onClick = {
                focus.clearFocus()
                previewTarget = PreviewProposalTarget(
                  proposalId = proposal.id,
                  option = opt,
                  recommended = idx == 0,
                  seenRev = plan.rev,
                )
              },
            )
          }
        }

        // 5. Fleet lineup grouped by ascending wave (core priority content)
        if (waves.isNotEmpty()) {
          val totalWaves = waves.size
          waves.forEach { (wave, waveShips) ->
            item(key = "wave-hdr-$wave") {
              PlanWaveHeader(wave = wave, totalWaves = totalWaves, ko = ko)
            }
            items(waveShips, key = { "ship-${it.id}" }) { ship ->
              PlanShipCard(
                nav = nav,
                ship = ship,
                accent = accent,
                ko = ko,
                onClick = {
                  focus.clearFocus()
                  selectedShipId = ship.id
                },
              )
            }
          }
        }

        // 6. Commodore consults (only when present)
        if (latestConsults.isNotEmpty() && !imeVisible) {
          item(key = "consults-hdr") {
            Text(
              text = ko.word("사령관 의견", "Commodore input"),
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.Bold,
              modifier = Modifier.padding(top = 4.dp),
            )
          }
          items(latestConsults, key = { "consult-${it.id}" }) { consult ->
            PlanConsultCard(nav = nav, consult = consult, ko = ko)
          }
        }

        // Compact landscape parity with iOS (E2): hide pinned Launch and place it only after scrolling past the fleet with keyboard closed.
        if (PlanLaunchGuard.canShowScrollEndLaunch(
            shipsCount = plan.ships.size,
            isPending = store.pending != null,
            imeVisible = imeVisible,
            availableHeightDp = availableHeightDp,
          ) && !deck
        ) {
          item(key = "compact-launch") {
            Button(
              onClick = {
                focus.clearFocus()
                launchConfirmOpen = true
              },
              enabled = store.pending == null,
              modifier = Modifier.fillMaxWidth().padding(top = 4.dp).heightIn(min = 48.dp),
              shape = RoundedCornerShape(16.dp),
              colors = accent.buttonColors(),
            ) {
              Text(
                text = ko.word("작전 개시", "Launch"),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
              )
            }
          }
        }
      }

      // Bottom pinned talk-to-edit composer + single strong primary Launch CTA.
      AttachmentDraftStrip(store.attachments, imageStrings)
      Column(
        modifier = Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 6.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        AdmiralComposer(
          nav = nav,
          accent = accent,
          compact = isShortLandscape,
          onDeck = { deck = it },
          openActivity = {},
          clear = {},
          inPlanStage = true,
        )

        // Pinned Launch button is hidden whenever the fleet lineup is obscured (IME open or short landscape).
        if (canInlineLaunch && !deck) {
          Button(
            onClick = {
              focus.clearFocus()
              launchConfirmOpen = true
            },
            enabled = store.pending == null,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            shape = RoundedCornerShape(16.dp),
            colors = accent.buttonColors(),
          ) {
            Text(
              text = ko.word("작전 개시", "Launch"),
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.Bold,
              maxLines = 1,
            )
          }
        }
      }
    }
  }

  // Sheet 1: Ship detail sheet
  val selectedShip = selectedShipId?.let { id -> plan.ships.firstOrNull { it.id == id } }
  if (selectedShip != null) {
    PlanShipDetailSheet(
      nav = nav,
      plan = plan,
      ship = selectedShip,
      crewList = crewList,
      accent = accent,
      onClose = { selectedShipId = null },
    )
  }

  // Sheet 2: Proposal preview sheet
  previewTarget?.let { target ->
    PlanProposalPreviewSheet(
      nav = nav,
      plan = plan,
      target = target,
      accent = accent,
      onClose = { previewTarget = null },
      onApply = {
        store.editPlan(
          planId = plan.id,
          rev = target.seenRev,
          edit = AdmiralPlanEdit.Option(target.proposalId, target.option.id),
        )
        previewTarget = null
      },
    )
  }

  // Sheet 3: Planning journal sheet
  if (journalOpen) {
    PlanJournalSheet(
      nav = nav,
      plan = plan,
      onClose = { journalOpen = false },
      onRequestClosePlan = {
        journalOpen = false
        if (plan.ships.isEmpty()) {
          store.closePlan(plan.id)
        } else {
          closeConfirmOpen = true
        }
      },
    )
  }

  // Sheet 4A: Launch confirmation sheet (strict seenRev + 500ms conflict lock, never auto-relaunch)
  if (launchConfirmOpen) {
    PlanLaunchConfirmSheet(
      nav = nav,
      plan = plan,
      accent = accent,
      onClose = { launchConfirmOpen = false },
    )
  }

  // Sheet 4B: Close plan confirmation sheet
  if (closeConfirmOpen) {
    PlanCloseConfirmSheet(
      nav = nav,
      plan = plan,
      onClose = { closeConfirmOpen = false },
      onConfirmClose = {
        closeConfirmOpen = false
        store.closePlan(plan.id)
      },
    )
  }
}

@Composable
private fun PlanTopHeader(
  title: String,
  moveCount: Int,
  onLeave: () -> Unit,
  onOpenJournal: () -> Unit,
) {
  val ko = isAppKorean()
  val foreground = MaterialTheme.colorScheme.onSurface
  Row(
    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    Row(
      modifier = Modifier
        .clip(RoundedCornerShape(12.dp))
        .clickable(role = Role.Button, onClick = onLeave)
        .heightIn(min = 44.dp)
        .padding(horizontal = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
      Icon(
        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
        contentDescription = null,
        tint = foreground,
        modifier = Modifier.size(20.dp),
      )
      Text(
        text = ko.word("대화로", "Back to chat"),
        style = MaterialTheme.typography.labelLarge,
        color = foreground,
        maxLines = 1,
      )
    }

    Text(
      text = title,
      modifier = Modifier.weight(1f).padding(horizontal = 4.dp),
      style = MaterialTheme.typography.titleMedium,
      fontWeight = FontWeight.Bold,
      color = foreground,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )

    Row(
      modifier = Modifier
        .clip(RoundedCornerShape(50))
        .background(MaterialTheme.colorScheme.surfaceContainerHigh)
        .clickable(role = Role.Button, onClick = onOpenJournal)
        .heightIn(min = 38.dp)
        .padding(horizontal = 10.dp, vertical = 6.dp)
        .semantics {
          contentDescription = ko.word("입안 일지 ${moveCount}건", "Planning log, $moveCount moves")
        },
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      Text(
        text = ko.word("일지", "Log"),
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
      )
      Text(
        text = moveCount.toString(),
        style = MaterialTheme.typography.labelSmall,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
      )
    }
  }
}

@Composable
private fun PlanAimCard(plan: AdmiralPlan, ko: Boolean) {
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      if (plan.aim.isNotBlank()) {
        Text(
          text = plan.aim,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
      if (!plan.due.isNullOrBlank()) {
        Text(
          text = "${ko.word("기한", "Due")}: ${plan.due}",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      if (!plan.win.isNullOrBlank()) {
        Text(
          text = "${ko.word("완료 기준", "Success")}: ${plan.win}",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
  }
}

@Composable
private fun PlanErrorBanner(
  message: String,
  onRefresh: () -> Unit,
  onDismiss: () -> Unit,
) {
  val ko = isAppKorean()
  Surface(
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.errorContainer,
    contentColor = MaterialTheme.colorScheme.onErrorContainer,
    modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Assertive },
  ) {
    Row(
      modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Icon(Icons.Rounded.WarningAmber, null, modifier = Modifier.size(18.dp))
      Text(
        text = message,
        modifier = Modifier.weight(1f),
        style = MaterialTheme.typography.bodySmall,
      )
      TextButton(onClick = onRefresh) {
        Text(ko.word("새로고침", "Refresh"), maxLines = 1)
      }
      IconButton(onClick = onDismiss) {
        Icon(Icons.Rounded.Close, ko.word("닫기", "Close"))
      }
    }
  }
}

@Composable
private fun PlanBriefingCard(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  dialog: PlanDialogState,
  noCommodores: Boolean,
  accent: ConversationAccent,
  reduced: Boolean,
  ko: Boolean,
) {
  val state = nav.store.state
  Surface(
    shape = RoundedCornerShape(18.dp),
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
    contentColor = MaterialTheme.colorScheme.onSurface,
    border = BorderStroke(1.dp, accent.button.copy(alpha = 0.35f)),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier.padding(12.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        AdmiralAvatarView(
          style = state.style,
          state = if (dialog.waiting != null) "working" else state.status,
          activity = if (dialog.waiting != null) "think" else state.activityStep,
          attentionTone = state.attentionTone,
          sizeDp = 30.dp,
          reducedMotion = reduced,
        )
        Text(
          text = ko.word("제독", "Admiral"),
          style = MaterialTheme.typography.labelLarge,
          fontWeight = FontWeight.Bold,
        )
        if (dialog.admiralSpeech?.streaming == true) {
          CircularProgressIndicator(
            modifier = Modifier.size(12.dp),
            strokeWidth = 1.8.dp,
            color = accent.button,
          )
        }
      }

      if (noCommodores) {
        Text(
          text = ko.word(
            "아직 불러올 사령관이 없어요. 먼저 사령관을 만들어 주세요.",
            "No Commodores yet. Create a Commodore first to assemble a fleet.",
          ),
          style = MaterialTheme.typography.bodyMedium,
        )
        nav.createCommodore?.let { openCreate ->
          OutlinedButton(onClick = openCreate) {
            Text(ko.word("사령관 만들기", "Create Commodore"), maxLines = 1)
          }
        }
      } else {
        dialog.admiralSpeech?.let { speech ->
          Text(
            text = speech.text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
          )
        }

        dialog.waiting?.let { wait ->
          val consultNames = wait.consultingIds.map { id -> nav.crewName(id).ifBlank { id } }
          val headline = waitingHeadline(wait.kind, ko)
          val detail = if (wait.kind == PlanWaitKind.CONSULTING || (wait.kind == PlanWaitKind.SLOW && consultNames.isNotEmpty())) {
            waitingConsultDetail(consultNames, ko)
          } else {
            null
          }
          Row(
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            CircularProgressIndicator(
              modifier = Modifier.padding(top = 2.dp).size(14.dp),
              strokeWidth = 2.dp,
              color = accent.button,
            )
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                text = headline,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
              if (detail != null) {
                Text(
                  text = detail,
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
          }
        }

        if (!dialog.lastUserText.isNullOrBlank()) {
          Surface(
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surfaceContainer,
            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
          ) {
            Text(
              text = dialog.lastUserText,
              style = MaterialTheme.typography.labelMedium,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun PlanWaveHeader(wave: Int, totalWaves: Int, ko: Boolean) {
  Row(
    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = ko.word("${wave}진", "Wave $wave"),
      style = MaterialTheme.typography.titleSmall,
      fontWeight = FontWeight.Bold,
      color = MaterialTheme.colorScheme.onSurface,
    )
    Text(
      text = waveDescription(wave, totalWaves, ko),
      style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
private fun PlanShipCard(
  nav: AdmiralNavigation,
  ship: AdmiralPlanShip,
  accent: ConversationAccent,
  ko: Boolean,
  onClick: () -> Unit,
) {
  val name = nav.shipDisplayName(ship, ko)
  val subtitle = ko.word("${name}, 임무 ${ship.items.size}개", "$name, ${ship.items.size} items")
  val hasFallback = !ship.fallback.isNullOrBlank()
  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(18.dp),
    color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      CrewAvatar(nav, ship.targetId, name, 40.dp)
      Column(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(
          text = ship.goal,
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
        )
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = subtitle,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f, fill = false),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          if (hasFallback) {
            Text(
              text = ko.word("돌파안", "Fallback"),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurface,
              modifier = Modifier
                .background(accent.button.copy(alpha = 0.22f), RoundedCornerShape(50))
                .padding(horizontal = 7.dp, vertical = 2.dp),
              maxLines = 1,
            )
          }
        }
      }
      Icon(
        imageVector = Icons.Rounded.ChevronRight,
        contentDescription = ko.word("배 상세 보기", "Open ship details"),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun PlanConsultCard(
  nav: AdmiralNavigation,
  consult: AdmiralPlanConsult,
  ko: Boolean,
) {
  val name = nav.crewName(consult.commodoreId).ifBlank { consult.commodoreId }
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier.padding(12.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        CrewAvatar(nav, consult.commodoreId, name, 30.dp)
        Text(
          text = name,
          style = MaterialTheme.typography.labelLarge,
          fontWeight = FontWeight.SemiBold,
          modifier = Modifier.weight(1f),
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      when (consult.status) {
        "pending" -> Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
          Text(
            text = ko.word("의견을 정리하고 있어요…", "Preparing response…"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        "failed" -> Text(
          text = ko.word("응답을 받지 못했어요", "Could not reach"),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
        )
        else -> {
          val rows = buildList {
            consult.approach?.let { add(ko.word("방법", "Approach") to it) }
            consult.fallback?.let { add(ko.word("막히면", "If blocked") to it) }
            consult.check?.let { add(ko.word("확인", "Check") to it) }
          }
          if (rows.isEmpty()) {
            Text(text = consult.question, style = MaterialTheme.typography.bodySmall)
          } else {
            rows.forEach { (label, value) ->
              Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                  text = label,
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.SemiBold,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                  text = value,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurface,
                )
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun PlanOptionCard(
  option: AdmiralPlanOption,
  recommended: Boolean,
  accent: ConversationAccent,
  ko: Boolean,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(16.dp),
    color = if (recommended) accent.button.copy(alpha = 0.14f) else MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface,
    border = if (recommended) BorderStroke(1.dp, accent.button.copy(alpha = 0.55f)) else null,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Column(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        if (recommended) {
          Text(
            text = ko.word("제독 추천", "Admiral suggests"),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
          )
        }
        Text(
          text = option.label,
          style = MaterialTheme.typography.bodyMedium,
          fontWeight = FontWeight.SemiBold,
        )
        if (!option.detail.isNullOrBlank()) {
          Text(
            text = option.detail,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
      Icon(
        imageVector = Icons.Rounded.ChevronRight,
        contentDescription = ko.word("미리 보기", "Preview"),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun PlanShipDetailSheet(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  ship: AdmiralPlanShip,
  crewList: List<PlanCrewOption>,
  accent: ConversationAccent,
  onClose: () -> Unit,
) {
  val store = nav.store
  val ko = isAppKorean()
  val name = nav.shipDisplayName(ship, ko)
  val busy = store.pending != null
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val swapCandidates = remember(crewList, ship.crewId, ship.isTaskforce) {
    crewList.filter { it.id != ship.crewId || it.isTaskforce != ship.isTaskforce }
  }

  ModalBottomSheet(
    onDismissRequest = onClose,
    sheetState = sheetState,
    sheetMaxWidth = 720.dp,
    contentColor = MaterialTheme.colorScheme.onSurface,
    dragHandle = null,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .navigationBarsPadding()
        .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
      // Header
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        CrewAvatar(nav, ship.targetId, name, 44.dp)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = ship.goal,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
          )
          Text(
            text = ko.word("${name}, ${ship.wave}진", "$name, Wave ${ship.wave}"),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        IconButton(onClick = onClose) {
          Icon(Icons.Rounded.Close, ko.word("닫기", "Close"))
        }
      }

      HorizontalDivider(modifier = Modifier.padding(vertical = 8.dp))

      // Scrollable details
      Column(
        modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        if (ship.why.isNotBlank()) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = ko.word("왜 ${name}인가요", "Why $name"),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Bold,
            )
            ship.why.split('\n').filter { it.isNotBlank() }.forEach { line ->
              Text(text = line, style = MaterialTheme.typography.bodyMedium)
            }
          }
        }

        if (ship.items.isNotEmpty()) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = ko.word("맡길 임무", "Assigned items"),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Bold,
            )
            ship.items.forEach { item ->
              Text(text = "· $item", style = MaterialTheme.typography.bodyMedium)
            }
          }
        }

        if (!ship.personWords.isNullOrBlank()) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = delegationFieldTitle("personWords", ko),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Bold,
            )
            Text(text = ship.personWords.trim(), style = MaterialTheme.typography.bodyMedium)
          }
        }

        if (!ship.constraints.isNullOrBlank()) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = delegationFieldTitle("constraints", ko),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Bold,
            )
            Text(text = ship.constraints.trim(), style = MaterialTheme.typography.bodyMedium)
          }
        }

        if (!ship.fallback.isNullOrBlank()) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = ko.word("돌파안", "Fallback plan"),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Bold,
            )
            Text(text = ship.fallback, style = MaterialTheme.typography.bodyMedium)
          }
        }

        if (swapCandidates.isNotEmpty()) {
          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              text = ko.word("다른 사령관에게", "Reassign to"),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Bold,
            )
            FlowRow(
              horizontalArrangement = Arrangement.spacedBy(8.dp),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              swapCandidates.forEach { candidate ->
                Surface(
                  onClick = {
                    if (!busy) {
                      val edit = if (candidate.isTaskforce) {
                        AdmiralPlanEdit.Assign(shipId = ship.id, taskforceId = candidate.id)
                      } else {
                        AdmiralPlanEdit.Assign(shipId = ship.id, commodoreId = candidate.id)
                      }
                      store.editPlan(plan.id, plan.rev, edit)
                      onClose()
                    }
                  },
                  enabled = !busy,
                  shape = RoundedCornerShape(50),
                  color = MaterialTheme.colorScheme.surfaceContainerHigh,
                  contentColor = MaterialTheme.colorScheme.onSurface,
                ) {
                  Row(
                    modifier = Modifier.padding(start = 6.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                  ) {
                    CrewAvatar(nav, candidate.targetId, candidate.name, 26.dp)
                    Text(
                      text = candidate.name,
                      style = MaterialTheme.typography.labelMedium,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
              }
            }
          }
        }
      }

      HorizontalDivider(modifier = Modifier.padding(vertical = 8.dp))

      // Pinned bottom ship edit buttons matching Console disable rules
      FlowRow(
        modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        OutlinedButton(
          onClick = {
            store.editPlan(plan.id, plan.rev, AdmiralPlanEdit.Wave(ship.id, ship.wave - 1))
            onClose()
          },
          enabled = !busy && canSendShipEarlier(ship),
        ) {
          Text(ko.word("먼저 보내기", "Send earlier"), maxLines = 1)
        }
        OutlinedButton(
          onClick = {
            store.editPlan(plan.id, plan.rev, AdmiralPlanEdit.Wave(ship.id, ship.wave + 1))
            onClose()
          },
          enabled = !busy && canSendShipLater(ship, plan.ships),
        ) {
          Text(ko.word("나중에 보내기", "Send later"), maxLines = 1)
        }
        OutlinedButton(
          onClick = {
            store.editPlan(plan.id, plan.rev, AdmiralPlanEdit.Hold(ship.id))
            onClose()
          },
          enabled = !busy,
        ) {
          Text(ko.word("보류하기", "Hold"), maxLines = 1)
        }
        OutlinedButton(
          onClick = {
            store.editPlan(plan.id, plan.rev, AdmiralPlanEdit.Drop(ship.id))
            onClose()
          },
          enabled = !busy && canDropShip(plan.ships),
          colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
        ) {
          Text(ko.word("이번엔 빼기", "Drop for now"), maxLines = 1)
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlanProposalPreviewSheet(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  target: PreviewProposalTarget,
  accent: ConversationAccent,
  onClose: () -> Unit,
  onApply: () -> Unit,
) {
  val ko = isAppKorean()
  val busy = nav.store.pending != null
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val diffs = remember(plan.ships, target.option.ships) {
    target.option.ships?.let { computeOptionDiff(plan.ships, it) }
  }

  ModalBottomSheet(
    onDismissRequest = onClose,
    sheetState = sheetState,
    sheetMaxWidth = 720.dp,
    contentColor = MaterialTheme.colorScheme.onSurface,
    dragHandle = null,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .navigationBarsPadding()
        .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          if (target.recommended) {
            Text(
              text = ko.word("제독 추천", "Admiral suggests"),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Bold,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          Text(
            text = target.option.label,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
          )
        }
        IconButton(onClick = onClose) {
          Icon(Icons.Rounded.Close, ko.word("닫기", "Close"))
        }
      }

      HorizontalDivider(modifier = Modifier.padding(vertical = 8.dp))

      Column(
        modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (!target.option.detail.isNullOrBlank()) {
          Text(
            text = target.option.detail,
            style = MaterialTheme.typography.bodyMedium,
          )
        }

        if (diffs != null) {
          if (diffs.isEmpty()) {
            Text(
              text = ko.word("함대 편성은 그대로 유지돼요.", "The fleet lineup stays the same."),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          } else {
            diffs.forEach { diff ->
              val name = nav.shipDisplayName(diff.ship, ko)
              val badge = diffBadgeLabel(diff, name, ko)
              val badgeBg = when (diff.kind) {
                PlanShipDiffKind.DROPPED -> MaterialTheme.colorScheme.errorContainer
                PlanShipDiffKind.MOVED -> accent.button.copy(alpha = 0.22f)
                PlanShipDiffKind.CHANGED -> MaterialTheme.colorScheme.secondaryContainer
                PlanShipDiffKind.JOINED -> accent.button.copy(alpha = 0.30f)
              }
              val badgeFg = when (diff.kind) {
                PlanShipDiffKind.DROPPED -> MaterialTheme.colorScheme.onErrorContainer
                PlanShipDiffKind.CHANGED -> MaterialTheme.colorScheme.onSecondaryContainer
                else -> MaterialTheme.colorScheme.onSurface
              }
              Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.surfaceContainer,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Row(
                  modifier = Modifier.padding(10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  CrewAvatar(nav, diff.ship.targetId, name, 32.dp)
                  Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                  ) {
                    Text(
                      text = badge,
                      style = MaterialTheme.typography.labelSmall,
                      fontWeight = FontWeight.SemiBold,
                      color = badgeFg,
                      modifier = Modifier
                        .background(badgeBg, RoundedCornerShape(50))
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                    Text(
                      text = diff.ship.goal,
                      style = MaterialTheme.typography.bodySmall,
                    )
                  }
                }
              }
            }
          }
        }
      }

      Spacer(Modifier.height(10.dp))

      Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        OutlinedButton(
          onClick = onClose,
          enabled = !busy,
        ) {
          Text(ko.word("취소", "Cancel"), maxLines = 1)
        }
        Button(
          onClick = onApply,
          enabled = !busy,
          modifier = Modifier.weight(1f),
          colors = accent.buttonColors(),
        ) {
          Text(ko.word("이 방안으로 고치기", "Apply option"), maxLines = 1)
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlanJournalSheet(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  onClose: () -> Unit,
  onRequestClosePlan: () -> Unit,
) {
  val store = nav.store
  val ko = isAppKorean()
  val busy = store.pending != null
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val now = remember(plan.rev, plan.moves.size) { System.currentTimeMillis() }

  ModalBottomSheet(
    onDismissRequest = onClose,
    sheetState = sheetState,
    sheetMaxWidth = 720.dp,
    contentColor = MaterialTheme.colorScheme.onSurface,
    dragHandle = null,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .navigationBarsPadding()
        .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = ko.word("입안 일지", "Planning Log"),
          style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.Bold,
          modifier = Modifier.weight(1f),
        )
        IconButton(onClick = onClose) {
          Icon(Icons.Rounded.Close, ko.word("닫기", "Close"))
        }
      }

      HorizontalDivider(modifier = Modifier.padding(vertical = 6.dp))

      LazyColumn(
        modifier = Modifier.weight(1f, fill = false).fillMaxWidth(),
        contentPadding = PaddingValues(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (plan.aside.isNotEmpty()) {
          item(key = "aside-hdr") {
            Text(
              text = ko.word("보류·내린 배", "Held or dropped ships"),
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.Bold,
            )
          }
          items(plan.aside, key = { "aside-${it.id}" }) { ship ->
            val name = nav.shipDisplayName(ship, ko)
            Surface(
              shape = RoundedCornerShape(14.dp),
              color = MaterialTheme.colorScheme.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Row(
                modifier = Modifier.padding(10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                CrewAvatar(nav, ship.targetId, name, 32.dp)
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Text(ship.goal, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                  Text(name, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                TextButton(
                  onClick = { store.editPlan(plan.id, plan.rev, AdmiralPlanEdit.Recall(ship.id)) },
                  enabled = !busy,
                ) {
                  Text(ko.word("다시 부르기", "Call back"), maxLines = 1)
                }
              }
            }
          }
        }

        if (plan.moves.isEmpty()) {
          item(key = "moves-empty") {
            Text(
              text = ko.word(
                "아직 바뀐 것이 없어요. 말씀하신 대로 함대가 바뀌면 여기 쌓여요.",
                "No changes yet. As the fleet shifts with your requests, each move is logged here.",
              ),
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(vertical = 8.dp),
            )
          }
        } else {
          items(plan.moves.asReversed(), key = { "move-${it.id}" }) { move ->
            val moveText = move.text.ifBlank { ko.word("편성 변경", "Plan updated") }
            val actor = if (move.by == "person") ko.word("나", "You") else ko.word("제독", "Admiral")
            val time = relativeTime(move.at, now, ko)
            val meta = listOf(actor, time).filter { it.isNotBlank() }.joinToString(" · ")
            Surface(
              shape = RoundedCornerShape(14.dp),
              color = MaterialTheme.colorScheme.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Text(text = moveText, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                Row(
                  modifier = Modifier.fillMaxWidth(),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Text(
                    text = meta,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                  )
                  TextButton(
                    onClick = { store.undoPlan(plan.id, move.id) },
                    enabled = !busy,
                  ) {
                    Text(ko.word("이 말 앞으로 되돌리기", "Revert before this"), maxLines = 1)
                  }
                }
              }
            }
          }
        }
      }

      HorizontalDivider(modifier = Modifier.padding(top = 6.dp))

      // Weak secondary destructive action at the bottom of the journal
      Row(
        modifier = Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.End,
      ) {
        TextButton(
          onClick = onRequestClosePlan,
          enabled = !busy,
          colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
        ) {
          Text(ko.word("입안 취소", "Cancel plan"), maxLines = 1)
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlanLaunchConfirmSheet(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  accent: ConversationAccent,
  onClose: () -> Unit,
) {
  val store = nav.store
  val ko = isAppKorean()
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

  var guard by remember(plan.id) { mutableStateOf(PlanLaunchGuard.open(plan.rev)) }
  var clockMs by remember(plan.id) { mutableLongStateOf(System.currentTimeMillis()) }

  // Detect live SSE rev drift while the confirmation sheet is open: NEVER auto-relaunch!
  LaunchedEffect(plan.rev) {
    if (plan.rev != guard.seenRev) {
      val now = System.currentTimeMillis()
      guard = guard.onRevisionChanged(plan.rev, now)
      clockMs = now
    }
  }

  // Re-evaluate lock expiration after 500ms double-tap guard.
  LaunchedEffect(guard.lockedUntilMs) {
    val remaining = guard.lockedUntilMs - System.currentTimeMillis()
    if (remaining > 0L) {
      delay(remaining + 20L)
      clockMs = System.currentTimeMillis()
    }
  }

  val waves = remember(plan.ships) { plan.waves }
  val opTitle = plan.name.ifBlank { plan.aim.ifBlank { ko.word("작전 입안", "Operation plan") } }
  val launching = store.pending == ConsoleRoute.ADMIRAL_PLAN_LAUNCH
  val canConfirm = guard.canConfirmLaunch(
    shipsCount = plan.ships.size,
    isPending = store.pending != null,
    nowMs = clockMs,
  )

  ModalBottomSheet(
    onDismissRequest = { if (!launching) onClose() },
    sheetState = sheetState,
    sheetMaxWidth = 720.dp,
    contentColor = MaterialTheme.colorScheme.onSurface,
    dragHandle = null,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .navigationBarsPadding()
        .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
      Text(
        text = ko.word("작전을 개시할까요?", "Launch this operation?"),
        style = MaterialTheme.typography.titleLarge,
        fontWeight = FontWeight.Bold,
      )
      Spacer(Modifier.height(4.dp))
      Text(
        text = ko.word(
          "개시하면 1진이 바로 떠나며 되돌릴 수 없어요.",
          "Wave 1 departs immediately and this cannot be undone.",
        ),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )

      Spacer(Modifier.height(10.dp))

      // Conflict / empty / error warnings inside the sheet
      if (guard.changedWarning) {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = MaterialTheme.colorScheme.errorContainer,
          contentColor = MaterialTheme.colorScheme.onErrorContainer,
          modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp).semantics { liveRegion = LiveRegionMode.Assertive },
        ) {
          Text(
            text = localizePlanError("plan_changed", ko),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(10.dp),
          )
        }
      }
      if (plan.ships.isEmpty()) {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = MaterialTheme.colorScheme.errorContainer,
          contentColor = MaterialTheme.colorScheme.onErrorContainer,
          modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        ) {
          Text(
            text = localizePlanError("plan_empty", ko),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(10.dp),
          )
        }
      } else if (guard.errorCode != null) {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = MaterialTheme.colorScheme.errorContainer,
          contentColor = MaterialTheme.colorScheme.onErrorContainer,
          modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        ) {
          Text(
            text = localizePlanError(guard.errorCode!!, ko),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(10.dp),
          )
        }
      }

      // Scrollable operation name + full leaving fleet list (E2 & E4 safe)
      Column(
        modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = if (plan.name.isNotBlank()) "〈${plan.name}〉" else opTitle,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.Bold,
        )
        PlanConfirmShipList(nav = nav, waves = waves, ko = ko)
      }

      Spacer(Modifier.height(12.dp))

      Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        OutlinedButton(
          onClick = onClose,
          enabled = !launching,
        ) {
          Text(ko.word("취소", "Cancel"), maxLines = 1)
        }
        Button(
          onClick = {
            store.launchPlan(plan.id, guard.seenRev) { result ->
              when (result) {
                is PlanLaunchResult.Launched -> onClose()
                is PlanLaunchResult.Conflict -> {
                  val now = System.currentTimeMillis()
                  val nextRev = result.serverRev ?: store.state.plan?.rev ?: guard.seenRev
                  guard = guard.onConflict(nextRev, now)
                  clockMs = now
                }
                is PlanLaunchResult.Failed -> {
                  if (result.code == "unknown_plan") onClose()
                  else guard = guard.onError(result.code)
                }
              }
            }
          },
          enabled = canConfirm,
          modifier = Modifier.weight(1f),
          colors = accent.buttonColors(),
        ) {
          if (launching) {
            CircularProgressIndicator(
              modifier = Modifier.size(18.dp),
              strokeWidth = 2.dp,
              color = accent.icon,
            )
          } else {
            Text(ko.word("작전 개시", "Launch"), maxLines = 1)
          }
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PlanCloseConfirmSheet(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  onClose: () -> Unit,
  onConfirmClose: () -> Unit,
) {
  val ko = isAppKorean()
  val busy = nav.store.pending != null
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val waves = remember(plan.ships) { plan.waves }
  val opTitle = plan.name.ifBlank { plan.aim.ifBlank { ko.word("작전 입안", "Operation plan") } }

  ModalBottomSheet(
    onDismissRequest = { if (!busy) onClose() },
    sheetState = sheetState,
    sheetMaxWidth = 720.dp,
    contentColor = MaterialTheme.colorScheme.onSurface,
    dragHandle = null,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .navigationBarsPadding()
        .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
      Text(
        text = ko.word("이 입안을 취소할까요? 되돌릴 수 없어요.", "Cancel this plan? This cannot be undone."),
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
      )
      Spacer(Modifier.height(10.dp))

      Column(
        modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = if (plan.name.isNotBlank()) "〈${plan.name}〉" else opTitle,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.Bold,
        )
        PlanConfirmShipList(nav = nav, waves = waves, ko = ko)
      }

      Spacer(Modifier.height(12.dp))

      Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        OutlinedButton(
          onClick = onClose,
          enabled = !busy,
        ) {
          Text(ko.word("계속 입안하기", "Keep planning"), maxLines = 1)
        }
        Button(
          onClick = onConfirmClose,
          enabled = !busy,
          modifier = Modifier.weight(1f),
          colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.error,
            contentColor = MaterialTheme.colorScheme.onError,
          ),
        ) {
          Text(ko.word("입안 취소", "Cancel plan"), maxLines = 1)
        }
      }
    }
  }
}

@Composable
private fun PlanConfirmShipList(
  nav: AdmiralNavigation,
  waves: Map<Int, List<AdmiralPlanShip>>,
  ko: Boolean,
) {
  waves.forEach { (wave, waveShips) ->
    Text(
      text = ko.word("${wave}진", "Wave $wave"),
      style = MaterialTheme.typography.labelMedium,
      fontWeight = FontWeight.Bold,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(top = 2.dp),
    )
    waveShips.forEach { ship ->
      val name = nav.shipDisplayName(ship, ko)
      Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          CrewAvatar(nav, ship.targetId, name, 32.dp)
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(ship.goal, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            Text(
              text = ko.word("${name}, 임무 ${ship.items.size}개", "$name, ${ship.items.size} items"),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }
}
