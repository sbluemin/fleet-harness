package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle

// ── Detail Screen ───────────────────────────────────────────────────────────

private enum class DetailConfirmKind {
  APPROVE,
  APPROVE_ALL,
  COMMENCE,
  STOP,
  HAND_OFF,
  COMPLETE,
  REOPEN,
  ARCHIVE,
  RETURN_HOLD,
  DISCARD_FOLLOWUP,
}

private enum class DetailInputKind {
  EDIT,
  PLAN,
  STEER,
  EXTEND,
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ObjectiveDetailScreen(
  resolution: ObjectiveDetailResolution,
  sessionKey: String,
  commodoreName: String,
  theaterNames: Map<String, String>,
  strings: ObjectivesStrings,
  reducedMotion: Boolean,
  listState: LazyListState,
  isRefreshing: Boolean,
  onBack: () -> Unit,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  focusMissionId: String? = null,
  onArchiveStandalone: ((ObjectiveItem) -> Unit)? = null,
  session: ConsoleSessionHandle? = null,
  // Read-only session for evidence files and shared folder; works on archived details too.
  readSession: ConsoleSessionHandle? = session,
  boardController: ObjectivesBoardController? = null,
  isMutating: Boolean = false,
  // Reads who is waiting and what they asked; separate from [session] so a read-only detail can show it.
  waitingSession: ConsoleSessionHandle? = session,
  onTalkToCommodore: (() -> Unit)? = null,
  busy: Boolean = false,
  reviewHeader: (@Composable () -> Unit)? = null,
  onSubmission: ((ReviewSubmission) -> Unit)? = null,
) {
  val foundObjective = (resolution as? ObjectiveDetailResolution.Found)?.objective
  val fileTransport = readSession ?: session ?: waitingSession
  val canMutate = foundObjective != null &&
    session != null &&
    boardController != null &&
    boardController.canWrite(session) &&
    !foundObjective.archived
  val canArchive = foundObjective != null &&
    !foundObjective.archived &&
    (foundObjective.isDone || !foundObjective.hasSession) &&
    (onArchiveStandalone != null || canMutate)
  var overflowMenuOpen by remember(sessionKey, foundObjective?.id) { mutableStateOf(false) }
  var actionError by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var actionNotice by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var pendingConfirm by remember(sessionKey, foundObjective?.id) { mutableStateOf<DetailConfirmKind?>(null) }
  var pendingProposals by remember(sessionKey, foundObjective?.id) { mutableStateOf(emptyList<ObjectiveProposalItem>()) }
  var pendingReturnHoldTarget by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var pendingDiscardFollowup by remember(sessionKey, foundObjective?.id) { mutableStateOf<ObjectiveFollowupCandidate?>(null) }
  var activeInputDialog by remember(sessionKey, foundObjective?.id) { mutableStateOf<DetailInputKind?>(null) }
  var activeViewerTarget by remember(sessionKey, foundObjective?.id) { mutableStateOf<ObjectiveViewerTarget?>(null) }
  var sharedReloadTick by remember(sessionKey, foundObjective?.id) { mutableIntStateOf(0) }
  var sharedFolderState by remember(sessionKey, foundObjective?.id) { mutableStateOf<SharedFolderUiState>(SharedFolderUiState.Loading) }
  val coroutineScope = rememberCoroutineScope()

  LaunchedEffect(foundObjective?.id, foundObjective?.boardUpdatedAt, sessionKey, fileTransport, sharedReloadTick) {
    val obj = foundObjective
    val transport = fileTransport
    if (obj == null || transport == null) {
      sharedFolderState = SharedFolderUiState.Loading
      return@LaunchedEffect
    }
    if (!transport.isValid) {
      sharedFolderState = SharedFolderUiState.Failed(strings.blockedSessionBody)
      return@LaunchedEffect
    }
    if (sharedFolderState !is SharedFolderUiState.Loaded) {
      sharedFolderState = SharedFolderUiState.Loading
    }
    try {
      val resp = transport.objectiveFileRead(ObjectiveFileRoute.SharedList(obj.id))
      if (!transport.isValid) {
        sharedFolderState = SharedFolderUiState.Failed(strings.blockedSessionBody)
        return@LaunchedEffect
      }
      sharedFolderState = if (resp.status in 200..299) {
        val parsed = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
          ObjectiveFilesContract.parseSharedList(resp.body)
        }
        SharedFolderUiState.Loaded(parsed)
      } else {
        val code = ObjectiveFilesContract.parseServerErrorCode(resp.body)
        SharedFolderUiState.Failed(strings.describeFileLoadError(code, resp.status))
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: com.dotobokuri.fleet.nativeapp.data.FleetException) {
      sharedFolderState = SharedFolderUiState.Failed(strings.describeError(e))
    } catch (_: Throwable) {
      sharedFolderState = SharedFolderUiState.Failed(strings.sharedFolderFailed)
    }
  }

  LaunchedEffect(foundObjective?.id, foundObjective?.archived, foundObjective?.followups, canMutate) {
    if (pendingConfirm == DetailConfirmKind.DISCARD_FOLLOWUP) {
      val target = pendingDiscardFollowup
      val stillOpen = canMutate &&
        target != null &&
        foundObjective?.followups?.any { it.id == target.id && it.state == "open" } == true
      if (!stillOpen) {
        pendingConfirm = null
        pendingDiscardFollowup = null
      }
    }
  }

  suspend fun submit(block: suspend () -> Unit) {
    onSubmission?.invoke(ReviewSubmission.SENDING)
    try {
      block()
      actionError = null
      pendingConfirm = null
      onSubmission?.invoke(ReviewSubmission.IDLE)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      if (onSubmission != null && e is ObjectiveActionException && e.reviewGone()) {
        onSubmission(ReviewSubmission.GONE)
        boardController?.refresh()
        return
      }
      onSubmission?.invoke(ReviewSubmission.FAILED)
      throw e
    }
  }

  fun runMutation(block: suspend () -> Unit) {
    if (isMutating || session == null || boardController == null) return
    actionError = null
    actionNotice = null
    coroutineScope.launch {
      try {
        submit(block)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        actionError = strings.describeActionError(e)
      }
    }
  }

  Scaffold(
    containerColor = MaterialTheme.colorScheme.background,
    topBar = reviewHeader ?: {
      CenterAlignedTopAppBar(
        expandedHeight = 56.dp * LocalDensity.current.fontScale.coerceAtLeast(1f),
        colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
          containerColor = MaterialTheme.colorScheme.background,
          titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
        navigationIcon = {
          IconButton(onClick = onBack) {
            Icon(
              imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
              contentDescription = strings.backAria,
            )
          }
        },
        title = {
          Text(
            text = foundObjective?.let { strings.detailPanelStatus(it.boardColumn) } ?: strings.title,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        },
        actions = {
          if (resolution is ObjectiveDetailResolution.Found) {
            IconButton(
              onClick = {
                sharedReloadTick += 1
                onRefresh()
              },
              enabled = !isRefreshing,
            ) {
              Icon(
                imageVector = Icons.Outlined.Refresh,
                contentDescription = strings.refreshAria,
              )
            }
            if ((canMutate || canArchive) && foundObjective != null) {
              Box {
                IconButton(
                  onClick = { overflowMenuOpen = true },
                  enabled = !isMutating,
                ) {
                  Icon(
                    imageVector = Icons.Outlined.MoreVert,
                    contentDescription = if (strings.isKorean) "작업 메뉴" else "Objective menu",
                  )
                }
                DropdownMenu(
                  expanded = overflowMenuOpen,
                  onDismissRequest = { overflowMenuOpen = false },
                ) {
                  if (canMutate) {
                    if (!foundObjective.isDone) {
                      DropdownMenuItem(
                        text = { Text(strings.editObjectiveAction) },
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.EDIT
                        },
                      )
                      DropdownMenuItem(
                        text = { Text(if (foundObjective.commanderStarted) strings.replanAction else strings.planAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.PLAN
                        },
                      )
                      if (foundObjective.commanderStarted) {
                        DropdownMenuItem(
                          text = { Text(strings.steerAction) },
                          onClick = {
                            overflowMenuOpen = false
                            activeInputDialog = DetailInputKind.STEER
                          },
                        )
                      }
                      if (foundObjective.awaitingHandoff) {
                        DropdownMenuItem(
                          text = { Text(strings.handOffAction) },
                          enabled = !busy,
                          onClick = {
                            overflowMenuOpen = false
                            pendingConfirm = DetailConfirmKind.HAND_OFF
                          },
                        )
                      }
                      if (foundObjective.awaitingReview && foundObjective.criteriaProposals.isEmpty() && !foundObjective.hasPendingEdits) {
                        DropdownMenuItem(
                          text = { Text(strings.completeAction) },
                          enabled = !busy,
                          onClick = {
                            overflowMenuOpen = false
                            pendingConfirm = DetailConfirmKind.COMPLETE
                          },
                        )
                      }
                    }
                    if (foundObjective.awaitingReview || foundObjective.isDone) {
                      DropdownMenuItem(
                        text = { Text(strings.extendAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.EXTEND
                        },
                      )
                    }
                    if (foundObjective.isDone) {
                      DropdownMenuItem(
                        text = { Text(strings.reopenAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.REOPEN
                        },
                      )
                    }
                    if (!foundObjective.isDone && foundObjective.commanderStarted) {
                      DropdownMenuItem(
                        text = { Text(strings.stopAction, color = MaterialTheme.colorScheme.error) },
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.STOP
                        },
                      )
                    }
                  }
                  if (canArchive) {
                    DropdownMenuItem(
                      text = { Text(strings.archiveAction) },
                      onClick = {
                        overflowMenuOpen = false
                        pendingConfirm = DetailConfirmKind.ARCHIVE
                      },
                    )
                  }
                }
              }
            }
          }
        },
      )
    },
    // Reserved for content anchored below the objective detail.
    bottomBar = {},
  ) { innerPadding ->
    when (resolution) {
      ObjectiveDetailResolution.None,
      ObjectiveDetailResolution.Loading,
      -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = true,
          title = strings.loading,
          body = null,
          actionLabel = null,
          onAction = null,
        )
      }
      is ObjectiveDetailResolution.Blocked -> {
        val (title, body) = blockedCopy(resolution.reason, strings)
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = title,
          body = body,
          actionLabel = null,
          onAction = null,
          isBlocked = true,
        )
      }
      ObjectiveDetailResolution.Missing -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = strings.detailMissingTitle,
          body = strings.detailMissingBody,
          actionLabel = strings.backAria,
          onAction = onBack,
        )
      }
      is ObjectiveDetailResolution.Error -> {
        CenteredStatusPane(
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
          loading = false,
          title = strings.genericLoadError,
          body = strings.describeError(resolution.cause),
          actionLabel = strings.retry,
          onAction = onRetry,
        )
      }
      is ObjectiveDetailResolution.Found -> {
        val objective = resolution.objective
        LaunchedEffect(focusMissionId, objective.id) {
          if (focusMissionId == null) return@LaunchedEffect
          val position = objective.missions.indexOfFirst { it.id == focusMissionId }
          if (position < 0) return@LaunchedEffect
          val sections = listOf(objective.note.isNotBlank() || objective.criteriaTotalCount > 0,
            objective.criteria.isNotEmpty(), objective.criteriaProposals.isNotEmpty()).count { it }
          listState.scrollToItem(2 + sections + position)
        }
        var briefExpanded by rememberSaveable(sessionKey, objective.commodoreId, objective.id) {
          mutableStateOf(false)
        }
        var retroExpanded by rememberSaveable(sessionKey, objective.commodoreId, objective.id) {
          mutableStateOf(false)
        }

        PullToRefreshBox(
          isRefreshing = isRefreshing,
          onRefresh = {
            sharedReloadTick += 1
            onRefresh()
          },
          modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding),
        ) {
          LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
          ) {
            item(key = "hero") {
              // Who is waiting and what they asked, read-only; talking goes to the owning commodore.
              if (waitingSession != null && !objective.archived) {
                ObjectiveWaitingInfo(waitingSession, objective, strings.isKorean, onTalkToCommodore)
              }
              DetailHeroHeader(
                objective = objective,
                commodoreName = commodoreName,
                theaterName = theaterNames[objective.theaterId],
                strings = strings,
                showReadOnlyBadge = !canMutate,
              )
            }

            if (actionError != null && pendingConfirm == null) {
              item(key = "action_error") {
                ActionFeedbackBanner(
                  message = actionError!!,
                  isError = true,
                  onDismiss = {
                    actionError = null
                    onSubmission?.invoke(ReviewSubmission.IDLE)
                  },
                )
              }
            } else if (actionNotice != null) {
              item(key = "action_notice") {
                ActionFeedbackBanner(
                  message = actionNotice!!,
                  isError = false,
                  onDismiss = { actionNotice = null },
                )
              }
            }

            if (canMutate && boardController != null && objective.livePersonHoldTargets.isNotEmpty()) {
              item(key = "person_hold_banner") {
                DetailPersonHoldSection(
                  targets = objective.livePersonHoldTargets,
                  reasons = objective.livePersonHoldReasons,
                  isMutating = isMutating,
                  strings = strings,
                  onReturn = { holdTarget ->
                    pendingReturnHoldTarget = holdTarget
                    pendingConfirm = DetailConfirmKind.RETURN_HOLD
                  },
                )
              }
            }

            if (objective.criteriaProposals.isNotEmpty()) {
              item(key = "proposals_section") {
                DetailProposalsSection(
                  objective = objective,
                  strings = strings,
                  canMutate = canMutate && !objective.isDone,
                  isMutating = isMutating,
                  onApprove = { proposalId ->
                    pendingProposals = objective.criteriaProposals.filter { it.id == proposalId }
                    pendingConfirm = DetailConfirmKind.APPROVE
                  },
                  onReject = { proposalId ->
                    runMutation {
                      boardController!!.rejectCriterionProposal(session!!, objective.selectionKey, proposalId)
                    }
                  },
                  onApproveAll = {
                    pendingProposals = objective.criteriaProposals
                    pendingConfirm = DetailConfirmKind.APPROVE_ALL
                  },
                )
              }
            }

            if (objective.followups.isNotEmpty() || objective.followupBatchItems.isNotEmpty()) {
              item(key = "followups_section") {
                DetailFollowupsSection(
                  objective = objective,
                  canMutate = canMutate,
                  isMutating = isMutating,
                  strings = strings,
                  onAdopt = { candidate ->
                    runMutation {
                      val batchId = java.util.UUID.randomUUID().toString()
                      boardController!!.adoptFollowups(
                        session!!,
                        objective.selectionKey,
                        batchId = batchId,
                        followups = listOf(candidate.id to candidate.rev),
                      )
                    }
                  },
                  onDiscard = { candidate ->
                    if (canMutate && !isMutating && candidate.state == "open") {
                      pendingDiscardFollowup = candidate
                      pendingConfirm = DetailConfirmKind.DISCARD_FOLLOWUP
                    }
                  },
                  onRetry = { batchItem ->
                    runMutation {
                      boardController!!.retryFollowup(
                        session!!,
                        objective.selectionKey,
                        batchId = batchItem.batchId,
                        candidateId = batchItem.candidateId,
                      )
                    }
                  },
                )
              }
            }

            if (canMutate && boardController != null) {
              item(key = "action_bar") {
                DetailActionBar(
                  objective = objective,
                  launchAvailable = boardController.isLaunchAvailable(objective.commodoreId),
                  isMutating = isMutating,
                  strings = strings,
                  busy = busy,
                  onCommence = { pendingConfirm = DetailConfirmKind.COMMENCE },
                  onSteer = { activeInputDialog = DetailInputKind.STEER },
                  onPlan = { activeInputDialog = DetailInputKind.PLAN },
                  onHandOff = { pendingConfirm = DetailConfirmKind.HAND_OFF },
                  onComplete = { pendingConfirm = DetailConfirmKind.COMPLETE },
                  onStop = { pendingConfirm = DetailConfirmKind.STOP },
                  onExtend = { activeInputDialog = DetailInputKind.EXTEND },
                )
              }
            }

            if (objective.note.isNotBlank() || objective.criteriaTotalCount > 0) {
              item(key = "overview") {
                DetailOverviewSection(
                  objective = objective,
                  strings = strings,
                  expanded = briefExpanded,
                  reducedMotion = reducedMotion,
                  onToggleExpanded = { briefExpanded = !briefExpanded },
                )
              }
            }

            if (objective.criteria.isNotEmpty()) {
              item(key = "criteria_section") {
                DetailCriteriaSection(
                  criteria = objective.criteria,
                  metCount = objective.criteriaMetCount,
                  strings = strings,
                )
              }
            }

            if (objective.missions.isNotEmpty()) {
              item(key = "missions_header") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
                  SectionHeader(
                    title = strings.sectionMissions,
                    trailing = strings.missionsSummary(objective.missionsDoneCount, objective.missionsTotalCount),
                  )
                }
              }
              itemsIndexed(
                items = objective.missions,
                key = { _, mission -> "mission:${mission.id}" },
              ) { index, mission ->
                DetailMissionRow(
                  focused = focusMissionId == mission.id,
                  index = index + 1,
                  mission = mission,
                  assigneeRole = objective.memberRole(mission.memberId) ?: strings.commanderRole,
                  strings = strings,
                  showDivider = index < objective.missions.lastIndex,
                )
              }
            }

            if (objective.decisions.isNotEmpty()) {
              item(key = "decisions_section") {
                DetailDecisionsSection(
                  decisions = objective.decisions.asReversed(),
                  strings = strings,
                )
              }
            }

            if (objective.results.isNotEmpty()) {
              item(key = "results_section") {
                DetailResultsSection(
                  results = objective.results,
                  strings = strings,
                  onOpenResult = { entry ->
                    activeViewerTarget = ObjectiveViewerTarget.Result(entry)
                  },
                )
              }
            }

            if (fileTransport != null) {
              item(key = "shared_folder_section") {
                DetailSharedFolderSection(
                  state = sharedFolderState,
                  strings = strings,
                  onRetry = { sharedReloadTick += 1 },
                  onOpenEntry = { entry ->
                    activeViewerTarget = ObjectiveViewerTarget.SharedFile(entry)
                  },
                )
              }
            }

            if (objective.handoff != null) {
              item(key = "retro") {
                DetailRetroSection(
                  handoff = objective.handoff,
                  strings = strings,
                  expanded = retroExpanded,
                  reducedMotion = reducedMotion,
                  onToggleExpanded = { retroExpanded = !retroExpanded },
                )
              }
            }

            item(key = "bottom_spacer") {
              Spacer(modifier = Modifier.height(20.dp))
            }
          }
        }
      }
    }
  }

  if (foundObjective != null && activeViewerTarget != null) {
    ObjectiveFileViewerDialog(
      objectiveId = foundObjective.id,
      target = activeViewerTarget!!,
      transport = fileTransport,
      strings = strings,
      onDismiss = { activeViewerTarget = null },
    )
  }

  if (foundObjective != null && pendingConfirm != null) {
    val isResume = foundObjective.commanderStarted && !foundObjective.planning
    val pendingProposal = pendingProposals.singleOrNull()
    val (dialogTitle, dialogBody, confirmLabel, isDestructive) = when (pendingConfirm!!) {
      DetailConfirmKind.APPROVE -> Quad(
        if (strings.isKorean) "기준 제안을 승인할까요?" else "Approve this proposal?",
        pendingProposal?.text ?: pendingProposal?.reason ?: foundObjective.title,
        strings.approveProposal,
        false,
      )
      DetailConfirmKind.APPROVE_ALL -> Quad(
        if (strings.isKorean) "기준 제안을 모두 승인할까요?" else "Approve all proposals?",
        if (strings.isKorean) "제안 ${foundObjective.criteriaProposals.size}건을 반영합니다."
        else "Apply ${foundObjective.criteriaProposals.size} proposals.",
        strings.approveAllProposals,
        false,
      )
      DetailConfirmKind.COMMENCE -> Quad(
        strings.commenceConfirmTitle(isResume),
        strings.commenceConfirmMessage(foundObjective.members.size, isResume),
        if (isResume) strings.resumeAction else strings.commenceAction,
        false,
      )
      DetailConfirmKind.STOP -> Quad(
        strings.stopConfirmTitle,
        strings.stopConfirmMessage,
        strings.stopAction,
        true,
      )
      DetailConfirmKind.HAND_OFF -> Quad(
        strings.handOffConfirmTitle,
        strings.handOffConfirmMessage,
        strings.handOffAction,
        false,
      )
      DetailConfirmKind.COMPLETE -> Quad(
        strings.completeConfirmTitle,
        strings.completeConfirmMessage,
        strings.completeAction,
        false,
      )
      DetailConfirmKind.REOPEN -> Quad(
        strings.reopenConfirmTitle,
        strings.reopenConfirmMessage,
        strings.reopenAction,
        false,
      )
      DetailConfirmKind.ARCHIVE -> Quad(
        strings.archiveConfirmTitle,
        strings.archiveConfirmMessage,
        strings.archiveAction,
        true,
      )
      DetailConfirmKind.RETURN_HOLD -> Quad(
        strings.returnHoldConfirmTitle,
        strings.returnHoldConfirmMessage,
        strings.returnToCommodoreAction,
        false,
      )
      DetailConfirmKind.DISCARD_FOLLOWUP -> Quad(
        strings.discardFollowupConfirmTitle,
        strings.discardFollowupConfirmMessage(pendingDiscardFollowup?.title.orEmpty()),
        strings.followupDiscardAction,
        true,
      )
    }
    val openFollowups = remember(foundObjective.id, foundObjective.followups) {
      foundObjective.followups.filter { it.state == "open" }
    }
    var selectedFollowupIds by remember(pendingConfirm, foundObjective.id) {
      mutableStateOf(emptySet<String>())
    }
    val blockedByTurn = busy && pendingConfirm in setOf(
      DetailConfirmKind.COMMENCE, DetailConfirmKind.HAND_OFF, DetailConfirmKind.COMPLETE, DetailConfirmKind.REOPEN,
    )
    val proposalStale = when (pendingConfirm) {
      DetailConfirmKind.APPROVE -> pendingProposal == null || pendingProposal !in foundObjective.criteriaProposals
      DetailConfirmKind.APPROVE_ALL -> pendingProposals != foundObjective.criteriaProposals
      else -> false
    }
    var batchId by remember(openFollowups, selectedFollowupIds) { mutableStateOf<String?>(null) }
    val dismiss = {
      if (!isMutating) {
        pendingConfirm = null
        pendingDiscardFollowup = null
        pendingProposals = emptyList()
        actionError = null
        onSubmission?.invoke(ReviewSubmission.IDLE)
      }
    }
    AlertDialog(
      onDismissRequest = dismiss,
      title = { Text(dialogTitle) },
      text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(dialogBody)
          if (proposalStale) Text(strings.describeServerErrorCode("unknown_proposal"), color = MaterialTheme.colorScheme.error)
          actionError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
          if (pendingConfirm == DetailConfirmKind.COMPLETE && openFollowups.isNotEmpty()) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
              text = strings.completeFollowupsLabel,
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            openFollowups.forEach { candidate ->
              val checked = selectedFollowupIds.contains(candidate.id)
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable(enabled = !isMutating) {
                    selectedFollowupIds = if (checked) {
                      selectedFollowupIds - candidate.id
                    } else {
                      selectedFollowupIds + candidate.id
                    }
                  }
                  .padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                androidx.compose.material3.Checkbox(
                  checked = checked,
                  enabled = !isMutating,
                  onCheckedChange = { isChecked ->
                    selectedFollowupIds = if (isChecked) {
                      selectedFollowupIds + candidate.id
                    } else {
                      selectedFollowupIds - candidate.id
                    }
                  },
                )
                Text(
                  text = candidate.title,
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurface,
                  modifier = Modifier.weight(1f),
                )
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(
          enabled = !isMutating && !blockedByTurn && !proposalStale,
          onClick = {
            val kind = pendingConfirm
            val chosenFollowups = if (kind == DetailConfirmKind.COMPLETE) {
              openFollowups
                .filter { selectedFollowupIds.contains(it.id) }
                .map { it.id to it.rev }
            } else {
              emptyList()
            }
            when (kind) {
              DetailConfirmKind.APPROVE -> runMutation {
                boardController!!.approveCriterionProposal(session!!, foundObjective.selectionKey, pendingProposal!!.id)
              }
              DetailConfirmKind.APPROVE_ALL -> runMutation {
                boardController!!.approveAllCriterionProposals(session!!, foundObjective.selectionKey)
              }
              DetailConfirmKind.COMMENCE -> runMutation {
                val failed = boardController!!.commenceObjective(session!!, foundObjective.selectionKey)
                if (failed.isNotEmpty()) {
                  actionNotice = strings.startFailedMembersNotice(failed)
                }
              }
              DetailConfirmKind.STOP -> runMutation {
                boardController!!.stopObjective(session!!, foundObjective.selectionKey)
              }
              DetailConfirmKind.HAND_OFF -> runMutation {
                boardController!!.handOffObjective(session!!, foundObjective.selectionKey)
              }
              DetailConfirmKind.COMPLETE -> runMutation {
                if (chosenFollowups.isNotEmpty() && batchId == null) batchId = java.util.UUID.randomUUID().toString()
                boardController!!.completeObjective(
                  session!!,
                  foundObjective.selectionKey,
                  batchId = batchId,
                  followups = chosenFollowups,
                )
              }
              DetailConfirmKind.REOPEN -> runMutation {
                boardController!!.completeObjective(session!!, foundObjective.selectionKey, undone = true)
              }
              DetailConfirmKind.ARCHIVE -> {
                if (onArchiveStandalone != null) {
                  pendingConfirm = null
                  onArchiveStandalone(foundObjective)
                } else {
                  runMutation {
                    boardController!!.archiveObjective(session!!, foundObjective.selectionKey)
                    onBack()
                  }
                }
              }
              DetailConfirmKind.RETURN_HOLD -> {
                val holdTarget = pendingReturnHoldTarget
                if (holdTarget != null) {
                  runMutation {
                    boardController!!.returnPersonHold(session!!, foundObjective.selectionKey, holdTarget)
                  }
                }
              }
              DetailConfirmKind.DISCARD_FOLLOWUP -> {
                val candidate = pendingDiscardFollowup
                val stillOpen = canMutate &&
                  candidate != null &&
                  session != null &&
                  boardController != null &&
                  boardController.canWrite(session) &&
                  !foundObjective.archived &&
                  foundObjective.followups.any { it.id == candidate.id && it.state == "open" }
                if (stillOpen && candidate != null) {
                  runMutation {
                    boardController!!.discardFollowup(
                      session!!,
                      foundObjective.selectionKey,
                      candidateId = candidate.id,
                    )
                  }
                }
              }
              null -> Unit
            }
          },
        ) {
          Text(
            text = confirmLabel,
            color = if (isDestructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
          )
        }
      },
      dismissButton = {
        TextButton(
          enabled = !isMutating,
          onClick = dismiss,
        ) {
          Text(strings.cancelButton)
        }
      },
    )
  }

  if (foundObjective != null && activeInputDialog != null && session != null && boardController != null) {
    val dismissInput: () -> Unit = {
      activeInputDialog = null
      onSubmission?.invoke(ReviewSubmission.IDLE)
    }
    when (activeInputDialog!!) {
      DetailInputKind.EDIT -> ObjectiveEditDialog(
        initialTitle = foundObjective.title,
        initialNote = foundObjective.note,
        initialToday = foundObjective.today,
        busy = busy,
        strings = strings,
        onDismiss = dismissInput,
        onSave = { title, note, today ->
          submit {
            boardController.patchObjective(
              session, foundObjective.selectionKey, title = title, note = note,
              today = today.takeIf { it != foundObjective.today },
            )
          }
          activeInputDialog = null
          actionNotice = strings.actionCompletedNotice
        },
      )
      DetailInputKind.PLAN -> ObjectiveContextDialog(
        title = strings.planDialogTitle,
        busy = busy,
        actionLabel = if (foundObjective.commanderStarted) strings.replanAction else strings.planAction,
        placeholder = strings.planContextPlaceholder,
        initialText = foundObjective.planRequest.orEmpty(),
        required = false,
        strings = strings,
        onDismiss = dismissInput,
        onSubmit = { context ->
          submit { boardController.requestPlan(session, foundObjective.selectionKey, context = context) }
          activeInputDialog = null
          actionNotice = strings.actionCompletedNotice
        },
      )
      DetailInputKind.STEER -> ObjectiveContextDialog(
        title = strings.steerDialogTitle,
        actionLabel = strings.steerAction,
        placeholder = strings.steerContextPlaceholder,
        initialText = "",
        required = false,
        strings = strings,
        onDismiss = dismissInput,
        onSubmit = { context ->
          submit { boardController.steerObjective(session, foundObjective.selectionKey, context = context) }
          activeInputDialog = null
          actionNotice = strings.actionCompletedNotice
        },
      )
      DetailInputKind.EXTEND -> ObjectiveContextDialog(
        title = strings.extendDialogTitle,
        busy = busy,
        actionLabel = strings.extendAction,
        placeholder = strings.extendContextPlaceholder,
        initialText = "",
        required = true,
        strings = strings,
        onDismiss = dismissInput,
        onSubmit = { context ->
          submit { boardController.extendObjective(session, foundObjective.selectionKey, context = context) }
          activeInputDialog = null
          actionNotice = strings.actionCompletedNotice
        },
      )
    }
  }
}

private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

@Composable
private fun DetailHeroHeader(
  objective: ObjectiveItem,
  commodoreName: String,
  theaterName: String?,
  strings: ObjectivesStrings,
  showReadOnlyBadge: Boolean = true,
) {
  val affiliation = listOfNotNull(
    commodoreName.takeIf(String::isNotBlank),
    theaterName?.takeIf(String::isNotBlank),
  ).joinToString(strings.affiliationSeparator)

  val metaParts = buildList {
    if (affiliation.isNotEmpty()) add(affiliation)
    // Headcount always includes the Commander (`members.size + 1`), accurate even when `members` is empty.
    add(strings.membersCount(objective.members.size + 1))
    if (objective.hasLivePersonHold) add(strings.personTurnBadge)
    if (objective.today) add(strings.todayBadge)
    if (objective.dueDate != null) add(strings.dueDateLabel(objective.dueDate))
    if (showReadOnlyBadge) add(strings.readOnlyBadge)
  }

  val progressParts = buildList {
    if (objective.missionsTotalCount > 0) {
      add(strings.missionsSummary(objective.missionsDoneCount, objective.missionsTotalCount))
    }
    if (objective.criteriaTotalCount > 0) {
      add(strings.criteriaProgress(objective.criteriaMetCount, objective.criteriaTotalCount))
    }
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    // Full non-truncated title (never duplicated in TopAppBar) so long titles remain completely accessible.
    Text(
      text = objective.title,
      style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onBackground,
      modifier = Modifier.semantics { heading() },
    )

    Text(
      text = metaParts.joinToString(strings.affiliationSeparator),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

    if (progressParts.isNotEmpty()) {
      Text(
        text = progressParts.joinToString(strings.affiliationSeparator),
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun DetailOverviewSection(
  objective: ObjectiveItem,
  strings: ObjectivesStrings,
  expanded: Boolean,
  reducedMotion: Boolean,
  onToggleExpanded: () -> Unit,
) {
  val brief = objective.note.trim()
  var overflows by remember(objective.id, brief) { mutableStateOf(false) }

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .then(
        if (reducedMotion) Modifier
        else Modifier.animateContentSize(tween(ObjectivesMotion.EXPAND_MS, easing = ObjectivesMotion.EaseOut)),
      ),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)

    if (brief.isNotEmpty()) {
      SectionHeader(title = strings.sectionOverview, trailing = null)
      Text(
        text = brief,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onBackground,
        maxLines = if (expanded) Int.MAX_VALUE else 3,
        overflow = TextOverflow.Ellipsis,
        onTextLayout = { layout ->
          if (!expanded && layout.hasVisualOverflow) {
            overflows = true
          }
        },
      )
      if (overflows || expanded) {
        TextButton(
          onClick = onToggleExpanded,
          contentPadding = PaddingValues(horizontal = 0.dp, vertical = 4.dp),
          modifier = Modifier
            .heightIn(min = 48.dp)
            .semantics {
              stateDescription = if (expanded) strings.briefLess else strings.briefMore
            },
        ) {
          Text(
            text = if (expanded) strings.briefLess else strings.briefMore,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Spacer(modifier = Modifier.width(4.dp))
          Icon(
            imageVector = if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }
      }
    }

    if (objective.criteriaTotalCount > 0) {
      val met = objective.criteriaMetCount
      val total = objective.criteriaTotalCount
      val ratio = met.toFloat() / total.toFloat()
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .semantics(mergeDescendants = true) {
            stateDescription = strings.criteriaProgress(met, total)
          },
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(
          text = strings.criteriaProgress(met, total),
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        LinearProgressIndicator(
          progress = { ratio.coerceIn(0f, 1f) },
          modifier = Modifier
            .fillMaxWidth()
            .height(2.dp)
            .clip(RoundedCornerShape(999.dp)),
          color = MaterialTheme.colorScheme.onBackground,
          trackColor = MaterialTheme.colorScheme.outlineVariant,
        )
      }
    }
  }
}

@Composable
private fun DetailCriteriaSection(
  criteria: List<ObjectiveCriterionItem>,
  metCount: Int,
  strings: ObjectivesStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionCriteria,
      trailing = strings.criteriaCountMeta(metCount, criteria.size),
    )
    criteria.forEachIndexed { index, criterion ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(vertical = 12.dp)
          .semantics(mergeDescendants = true) {
            stateDescription = if (criterion.isMet) strings.criterionMetAria else strings.criterionUnmetAria
          },
        verticalAlignment = Alignment.Top,
      ) {
        if (criterion.isMet) {
          Icon(
            imageVector = Icons.Outlined.Check,
            contentDescription = strings.criterionMetAria,
            tint = successAccentColor(),
            modifier = Modifier
              .padding(top = 2.dp)
              .size(18.dp),
          )
        } else {
          Box(
            modifier = Modifier
              .padding(top = 3.dp)
              .size(16.dp)
              .clip(CircleShape)
              .border(1.5.dp, MaterialTheme.colorScheme.outline, CircleShape),
          )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
          Text(
            text = criterion.text,
            style = MaterialTheme.typography.bodyMedium,
            color = if (criterion.isMet) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onBackground,
          )
          val evidence = criterion.metEvidence?.trim()
          if (!evidence.isNullOrEmpty()) {
            Text(
              text = strings.criterionEvidence(evidence),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun DetailProposalsSection(
  objective: ObjectiveItem,
  strings: ObjectivesStrings,
  canMutate: Boolean = false,
  isMutating: Boolean = false,
  onApprove: ((String) -> Unit)? = null,
  onReject: ((String) -> Unit)? = null,
  onApproveAll: (() -> Unit)? = null,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionCriteriaProposals(objective.criteriaProposals.size),
      trailing = null,
    )
    objective.criteriaProposals.forEachIndexed { index, proposal ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      val targetText = proposal.targetId?.let { targetId ->
        objective.criteria.firstOrNull { it.id == targetId }?.text
      }
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(
          text = strings.proposalKindLabel(proposal.kind),
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (proposal.kind == "revise" && !targetText.isNullOrBlank()) {
          Text(
            text = targetText,
            style = MaterialTheme.typography.bodySmall,
            textDecoration = TextDecoration.LineThrough,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        val bodyText = if (proposal.kind == "retire" || proposal.kind == "recheck") {
          targetText ?: proposal.text
        } else {
          proposal.text ?: targetText
        }
        if (!bodyText.isNullOrBlank()) {
          Text(
            text = bodyText,
            style = MaterialTheme.typography.bodyMedium,
            textDecoration = if (proposal.kind == "retire") TextDecoration.LineThrough else null,
            color = MaterialTheme.colorScheme.onBackground,
          )
        }
        if (!proposal.reason.isNullOrBlank()) {
          Text(
            text = proposal.reason,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        if (canMutate && onApprove != null && onReject != null) {
          Row(
            modifier = Modifier.padding(top = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            OutlinedButton(
              onClick = { onReject(proposal.id) },
              enabled = !isMutating,
            ) {
              Text(strings.rejectProposal)
            }
            Button(
              onClick = { onApprove(proposal.id) },
              enabled = !isMutating,
            ) {
              Text(strings.approveProposal)
            }
          }
        }
      }
    }
    if (canMutate && onApproveAll != null && objective.criteriaProposals.size > 1) {
      Button(
        onClick = onApproveAll,
        enabled = !isMutating,
        modifier = Modifier
          .fillMaxWidth()
          .padding(top = 6.dp),
      ) {
        Text(strings.approveAllProposals)
      }
    }
  }
}

@Composable
private fun DetailMissionRow(
  index: Int,
  mission: ObjectiveMissionItem,
  assigneeRole: String,
  strings: ObjectivesStrings,
  showDivider: Boolean,
  focused: Boolean = false,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .background(if (focused) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else Color.Transparent)
      .semantics(mergeDescendants = true) {
        stateDescription = if (mission.done) strings.missionDoneAria else strings.missionOpenAria
      },
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(vertical = 10.dp),
      verticalAlignment = Alignment.Top,
    ) {
      Text(
        text = index.toString(),
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier
          .width(22.dp)
          .padding(top = 2.dp),
      )

      Spacer(modifier = Modifier.width(8.dp))

      Column(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(3.dp),
      ) {
        Text(
          text = mission.title?.takeIf(String::isNotBlank) ?: mission.text,
          style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onBackground,
        )
        if (!mission.title.isNullOrBlank() && mission.text.isNotBlank() && mission.text != mission.title) {
          Text(
            text = mission.text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        Text(
          text = assigneeRole,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        val latest = mission.latestSummaryLine
        if (latest != null) {
          Text(
            text = latest,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }

      if (mission.done) {
        Spacer(modifier = Modifier.width(8.dp))
        Icon(
          imageVector = Icons.Outlined.Check,
          contentDescription = strings.missionDoneAria,
          tint = successAccentColor(),
          modifier = Modifier
            .padding(top = 2.dp)
            .size(18.dp),
        )
      }
    }
    if (showDivider) {
      HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    }
  }
}

@Composable
private fun DetailDecisionsSection(
  decisions: List<ObjectiveDecisionItem>,
  strings: ObjectivesStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionDecisions,
      trailing = decisions.size.toString(),
    )
    decisions.forEachIndexed { index, decision ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      val answer = decision.formattedAnswer(strings.decisionDeclined)
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(vertical = 10.dp)
          .semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(3.dp),
      ) {
        if (!decision.header.isNullOrBlank()) {
          Text(
            text = decision.header,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        Text(
          text = decision.questionText,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onBackground,
        )
        if (answer.isNotEmpty()) {
          Text(
            text = "→ $answer",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

@Composable
private fun DetailResultsSection(
  results: List<ObjectiveResultItem>,
  strings: ObjectivesStrings,
  onOpenResult: (ObjectiveResultItem) -> Unit,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    Spacer(modifier = Modifier.height(6.dp))
    SectionHeader(
      title = strings.sectionResults,
      trailing = results.size.toString(),
    )
    results.forEachIndexed { index, entry ->
      if (index > 0) {
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
      val title = when (entry) {
        is ObjectiveResultItem.PullRequest ->
          entry.label ?: entry.observationTitle ?: "${entry.owner}/${entry.repo} #${entry.number}"
        is ObjectiveResultItem.Evidence ->
          entry.label ?: entry.name
        is ObjectiveResultItem.Artifact ->
          entry.label ?: strings.resultUntitledArtifact
      }
      val subtitle = when (entry) {
        is ObjectiveResultItem.PullRequest ->
          "${entry.owner}/${entry.repo} #${entry.number}${strings.affiliationSeparator}${strings.prStateLabel(entry.observationState)}"
        is ObjectiveResultItem.Evidence -> listOfNotNull(
          entry.name.takeIf { entry.label != null },
          strings.formatBytes(entry.bytes),
        ).joinToString(strings.affiliationSeparator)
        is ObjectiveResultItem.Artifact ->
          entry.note ?: entry.url
      }
      val icon = when (entry) {
        is ObjectiveResultItem.PullRequest,
        is ObjectiveResultItem.Artifact,
        -> Icons.Outlined.Link
        is ObjectiveResultItem.Evidence ->
          if (entry.isImage) Icons.Outlined.Image else Icons.Outlined.Description
      }

      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(10.dp))
          .clickable(
            role = Role.Button,
            onClickLabel = strings.fileViewerOpenAria(title),
            onClick = { onOpenResult(entry) },
          )
          .padding(vertical = 10.dp)
          .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box(
          modifier = Modifier
            .size(40.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = title,
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.onBackground,
          )
          if (subtitle.isNotBlank()) {
            Text(
              text = subtitle,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        Spacer(modifier = Modifier.width(8.dp))
        Icon(
          imageVector = Icons.Outlined.ChevronRight,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

@Composable
private fun DetailRetroSection(
  handoff: ObjectiveHandoffItem,
  strings: ObjectivesStrings,
  expanded: Boolean,
  reducedMotion: Boolean,
  onToggleExpanded: () -> Unit,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .then(
        if (reducedMotion) Modifier
        else Modifier.animateContentSize(tween(ObjectivesMotion.EXPAND_MS, easing = ObjectivesMotion.EaseOut)),
      ),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
    SectionHeader(
      title = strings.sectionRetrospective,
      trailing = if (handoff.byCommander) strings.retroByCommander else strings.retroByReviewer,
    )
    if (expanded) {
      if (handoff.wentWell.isEmpty() && handoff.fellShort.isEmpty()) {
        Text(
          text = strings.retroEmpty,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      } else {
        if (handoff.wentWell.isNotEmpty()) {
          RetroPairBlock(
            heading = strings.retroWentWell,
            pairs = handoff.wentWell,
          )
        }
        if (handoff.fellShort.isNotEmpty()) {
          RetroPairBlock(
            heading = strings.retroFellShort,
            pairs = handoff.fellShort,
          )
        }
      }
    }
    TextButton(
      onClick = onToggleExpanded,
      contentPadding = PaddingValues(horizontal = 0.dp, vertical = 4.dp),
      modifier = Modifier
        .heightIn(min = 48.dp)
        .semantics {
          stateDescription = if (expanded) strings.briefLess else strings.briefMore
        },
    ) {
      Text(
        text = if (expanded) strings.briefLess else strings.briefMore,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Spacer(modifier = Modifier.width(4.dp))
      Icon(
        imageVector = if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(18.dp),
      )
    }
  }
}

@Composable
private fun RetroPairBlock(
  heading: String,
  pairs: List<ObjectiveRetroPair>,
) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(
      text = heading,
      style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    pairs.forEach { pair ->
      Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = pair.point,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurface,
        )
        if (pair.aside.isNotBlank()) {
          Text(
            text = pair.aside,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

@Composable
private fun SectionHeader(
  title: String,
  trailing: String?,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .semantics(mergeDescendants = true) { heading() },
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.weight(1f),
    )
    if (trailing != null) {
      Text(
        text = trailing,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun successAccentColor(): Color =
  com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current.positive

// ── Objective Action Bar, Banners & Dialogs ────────────────────────────────

@Composable
private fun ActionFeedbackBanner(
  message: String,
  isError: Boolean,
  onDismiss: () -> Unit,
) {
  Surface(
    color = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer,
    shape = RoundedCornerShape(10.dp),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer,
        modifier = Modifier.weight(1f),
      )
      IconButton(onClick = onDismiss, modifier = Modifier.size(32.dp)) {
        Icon(
          imageVector = Icons.Outlined.Close,
          contentDescription = null,
          tint = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer,
          modifier = Modifier.size(16.dp),
        )
      }
    }
  }
}

@Composable
private fun DetailActionBar(
  objective: ObjectiveItem,
  launchAvailable: Boolean,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  busy: Boolean,
  onCommence: () -> Unit,
  onSteer: () -> Unit,
  onPlan: () -> Unit,
  onHandOff: () -> Unit,
  onComplete: () -> Unit,
  onStop: () -> Unit,
  onExtend: () -> Unit,
) {
  val hasProposals = objective.criteriaProposals.isNotEmpty()
  val isResume = objective.commanderStarted && !objective.planning
  val commenceBlockedReason = when {
    hasProposals -> strings.criteriaPendingReason
    !launchAvailable -> strings.launchUnavailableReason
    else -> null
  }
  val completeBlockedReason = when {
    hasProposals -> strings.criteriaPendingReason
    objective.hasPendingEdits -> strings.steerRequiredReason
    else -> null
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .horizontalScroll(rememberScrollState()),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (!objective.isDone) {
        if (!objective.awaitingReview) {
          Button(
            onClick = onCommence,
            enabled = !isMutating && !busy && commenceBlockedReason == null,
          ) {
            Text(if (isResume) strings.resumeAction else strings.commenceAction)
          }
        }
        if (objective.hasPendingEdits) {
          Button(
            onClick = onSteer,
            enabled = !isMutating && !hasProposals && launchAvailable,
          ) {
            Text(strings.steerAction)
          }
        }
        OutlinedButton(
          onClick = onPlan,
          enabled = !isMutating && !busy && launchAvailable,
        ) {
          Text(if (objective.commanderStarted) strings.replanAction else strings.planAction)
        }
        if (objective.awaitingHandoff) {
          OutlinedButton(
            onClick = onHandOff,
            enabled = !isMutating && !busy,
          ) {
            Text(strings.handOffAction)
          }
        }
        if (objective.awaitingReview) {
          Button(
            onClick = onComplete,
            enabled = !isMutating && !busy && completeBlockedReason == null,
          ) {
            Text(strings.completeAction)
          }
        }
        if (objective.commanderStarted) {
          TextButton(
            onClick = onStop,
            enabled = !isMutating,
          ) {
            Text(
              strings.stopAction,
              color = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current.coral,
            )
          }
        }
      }
      if (objective.awaitingReview || objective.isDone) {
        OutlinedButton(
          onClick = onExtend,
          enabled = !isMutating && !busy && launchAvailable,
        ) {
          Text(strings.extendAction)
        }
      }
    }

    if (!objective.isDone) {
      val reason = if (objective.awaitingReview) completeBlockedReason else commenceBlockedReason
      if (reason != null) {
        Text(
          text = reason,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
  }
}

@Composable
private fun DetailFollowupsSection(
  objective: ObjectiveItem,
  canMutate: Boolean,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  onAdopt: (ObjectiveFollowupCandidate) -> Unit,
  onDiscard: (ObjectiveFollowupCandidate) -> Unit,
  onRetry: (ObjectiveFollowupBatchItem) -> Unit,
) {
  val canAdoptState = objective.awaitingReview || objective.isDone
  Surface(
    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.42f),
    shape = RoundedCornerShape(10.dp),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      if (objective.followups.isNotEmpty()) {
        Text(
          text = "${strings.followupsSectionTitle} (${objective.followups.size})",
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        objective.followups.forEach { candidate ->
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(8.dp))
              .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.75f))
              .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = candidate.title,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
              )
              Spacer(modifier = Modifier.width(8.dp))
              Text(
                text = strings.followupStateLabel(candidate.state),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            candidate.summary?.let { summary ->
              Text(
                text = summary,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            if (canMutate && candidate.state == "open") {
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                if (canAdoptState) {
                  OutlinedButton(
                    onClick = { onAdopt(candidate) },
                    enabled = !isMutating,
                  ) {
                    Text(strings.followupAdoptAction)
                  }
                }
                TextButton(
                  onClick = { onDiscard(candidate) },
                  enabled = !isMutating,
                ) {
                  Text(strings.followupDiscardAction)
                }
              }
            }
          }
        }
      }

      if (objective.followupBatchItems.isNotEmpty()) {
        Text(
          text = strings.followupBatchesSectionTitle,
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        objective.followupBatchItems.forEach { item ->
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(8.dp))
              .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.75f))
              .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                text = item.title,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
              )
              val batchErrorText = strings.followupBatchErrorLabel(item.error)
              Text(
                text = batchErrorText?.let { "${strings.followupStateLabel(item.state)} · $it" }
                  ?: strings.followupStateLabel(item.state),
                style = MaterialTheme.typography.bodySmall,
                color = if (item.state == "failed") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            if (canMutate && (item.state == "failed" || item.state == "confirming")) {
              OutlinedButton(
                onClick = { onRetry(item) },
                enabled = !isMutating,
              ) {
                Text(strings.followupRetryAction)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun DetailPersonHoldSection(
  targets: List<String>,
  reasons: Map<String, String>,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  onReturn: (String) -> Unit,
) {
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  Surface(
    color = tokens.apexGlow,
    shape = RoundedCornerShape(12.dp),
    border = androidx.compose.foundation.BorderStroke(1.dp, tokens.apex.copy(alpha = 0.35f)),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 14.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = strings.personHoldBannerTitle,
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
        color = tokens.apexInk,
      )
      targets.forEach { target ->
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = strings.personHoldTargetLabel(target),
              style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
              color = tokens.textPrimary,
            )
            reasons[target]?.takeIf { it.isNotBlank() }?.let { reason ->
              Text(
                text = reason,
                style = MaterialTheme.typography.bodySmall,
                color = tokens.textSecondary,
              )
            }
          }
          Spacer(modifier = Modifier.width(8.dp))
          OutlinedButton(
            onClick = { onReturn(target) },
            enabled = !isMutating,
          ) {
            Text(strings.returnToCommodoreAction)
          }
        }
      }
    }
  }
}

@Composable
private fun ObjectiveEditDialog(
  initialTitle: String,
  initialNote: String,
  initialToday: Boolean,
  busy: Boolean,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
  onSave: suspend (title: String, note: String, today: Boolean) -> Unit,
) {
  var title by remember { mutableStateOf(initialTitle) }
  var note by remember { mutableStateOf(initialNote) }
  var today by remember { mutableStateOf(initialToday) }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  val scope = rememberCoroutineScope()
  val canSave = !submitting && title.trim().isNotEmpty() && (!busy || today == initialToday)

  AlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(strings.editObjectiveTitle) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(
          value = title,
          onValueChange = {
            title = it
            errorText = null
          },
          label = { Text(strings.titleFieldLabel) },
          singleLine = true,
          enabled = !submitting,
          modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
          value = note,
          onValueChange = { note = it },
          label = { Text(strings.briefFieldLabel) },
          minLines = 3,
          maxLines = 6,
          enabled = !submitting,
          modifier = Modifier.fillMaxWidth(),
        )
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text(strings.todayToggleLabel, style = MaterialTheme.typography.bodyMedium)
          Switch(
            checked = today,
            onCheckedChange = { today = it },
            enabled = !submitting && !busy,
          )
        }
        if (errorText != null) {
          Text(
            text = errorText!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
      }
    },
    confirmButton = {
      TextButton(
        enabled = canSave,
        onClick = {
          submitting = true
          errorText = null
          scope.launch {
            try {
              onSave(title, note, today)
            } catch (e: CancellationException) {
              throw e
            } catch (e: Throwable) {
              errorText = strings.describeActionError(e)
            } finally {
              submitting = false
            }
          }
        },
      ) {
        Text(if (submitting) strings.workingStatus else strings.saveButton)
      }
    },
    dismissButton = {
      TextButton(enabled = !submitting, onClick = onDismiss) {
        Text(strings.cancelButton)
      }
    },
  )
}

@Composable
private fun ObjectiveContextDialog(
  title: String,
  actionLabel: String,
  placeholder: String,
  initialText: String,
  required: Boolean,
  busy: Boolean = false,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
  onSubmit: suspend (context: String) -> Unit,
) {
  var text by remember { mutableStateOf(initialText) }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  val scope = rememberCoroutineScope()
  val canSubmit = !submitting && !busy && (!required || text.trim().isNotEmpty())

  AlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(title) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(
          value = text,
          onValueChange = {
            text = it
            errorText = null
          },
          placeholder = { Text(placeholder) },
          minLines = 3,
          maxLines = 6,
          enabled = !submitting,
          modifier = Modifier.fillMaxWidth(),
        )
        if (errorText != null) {
          Text(
            text = errorText!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
      }
    },
    confirmButton = {
      TextButton(
        enabled = canSubmit,
        onClick = {
          submitting = true
          errorText = null
          scope.launch {
            try {
              onSubmit(text)
            } catch (e: CancellationException) {
              throw e
            } catch (e: Throwable) {
              errorText = strings.describeActionError(e)
            } finally {
              submitting = false
            }
          }
        },
      ) {
        Text(if (submitting) strings.workingStatus else actionLabel)
      }
    },
    dismissButton = {
      TextButton(enabled = !submitting, onClick = onDismiss) {
        Text(strings.cancelButton)
      }
    },
  )
}
