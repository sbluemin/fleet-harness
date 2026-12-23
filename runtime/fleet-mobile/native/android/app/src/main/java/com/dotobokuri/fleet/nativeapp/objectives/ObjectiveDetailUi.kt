package com.dotobokuri.fleet.nativeapp.objectives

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
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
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
import androidx.compose.runtime.key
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.SessionReadStore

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
  COMPACT,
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
  activity: Map<String, AgentSessionSnapshot>? = null,
  reviewHeader: (@Composable () -> Unit)? = null,
  onSubmission: ((ReviewSubmission) -> Unit)? = null,
  onOpenRelated: ((String) -> Unit)? = null,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  commodores: List<CommodoreItem> = emptyList(),
  activeObjectives: List<HomeActiveObjectiveItem> = emptyList(),
) {
  val foundObjective = (resolution as? ObjectiveDetailResolution.Found)?.objective
  val fileTransport = readSession ?: session ?: waitingSession
  // Opening a detail from Flow or a memory also acknowledges activity in Commander sessions.
  val context = LocalContext.current
  LaunchedEffect(fileTransport, foundObjective) {
    if (foundObjective != null && !foundObjective.archived && fileTransport?.isValid == true &&
      fileTransport.accessGrade == ConsoleEntry.ACCESS_FULL
    ) {
      SessionReadStore.forConsole(context, fileTransport.activeConsoleId)
        .unreadIds(listOf(foundObjective), viewingId = foundObjective.id)
    }
  }
  val sessions = activity ?: if (fileTransport != null && foundObjective != null && !foundObjective.archived) {
    rememberBoardActivity(fileTransport, listOf(foundObjective), 0)
  } else emptyMap()
  val busy = sessions[foundObjective?.id]?.busy == true
  val canMutate = foundObjective != null &&
    session != null &&
    boardController != null &&
    boardController.canWrite(session) &&
    !foundObjective.archived
  val canArchive = foundObjective != null &&
    !foundObjective.archived &&
    (foundObjective.isDone || !foundObjective.hasSession) &&
    (onArchiveStandalone != null || canMutate)
  val launchRoster = rememberLaunchRoster(fileTransport?.takeIf { foundObjective != null }, strings)
  var rosterEditor by remember(sessionKey, foundObjective?.id) { mutableStateOf<RosterEditor?>(null) }
  var overflowMenuOpen by remember(sessionKey, foundObjective?.id) { mutableStateOf(false) }
  var actionError by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var followupError by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var actionNotice by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var editingNote by remember(sessionKey, foundObjective?.id) { mutableStateOf<ObjectiveProposalItem?>(null) }
  var picks by rememberSaveable(sessionKey, foundObjective?.id, stateSaver = FollowupPicks.Saver) {
    mutableStateOf(FollowupPicks())
  }
  var related by rememberSaveable(sessionKey, foundObjective?.id) { mutableStateOf(emptyList<String>()) }
  val openRelated: (String) -> Unit = onOpenRelated ?: { id ->
    val existing = related.indexOf(id)
    related = when {
      id == foundObjective?.id -> emptyList()
      existing >= 0 -> related.take(existing + 1)
      else -> related + id
    }
  }
  var pendingConfirm by remember(sessionKey, foundObjective?.id) { mutableStateOf<DetailConfirmKind?>(null) }
  var pendingProposals by remember(sessionKey, foundObjective?.id) { mutableStateOf(emptyList<ObjectiveProposalItem>()) }
  var pendingReturnHoldTarget by remember(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var pendingDiscardFollowup by remember(sessionKey, foundObjective?.id) { mutableStateOf<ObjectiveFollowupCandidate?>(null) }
  var activeInputDialog by remember(sessionKey, foundObjective?.id) { mutableStateOf<DetailInputKind?>(null) }
  var activeViewerTarget by remember(sessionKey, foundObjective?.id) { mutableStateOf<ObjectiveViewerTarget?>(null) }
  var commanderChatOpen by rememberSaveable(sessionKey, foundObjective?.id) { mutableStateOf(false) }
  var commanderChatTargetMemberId by rememberSaveable(sessionKey, foundObjective?.id) { mutableStateOf<String?>(null) }
  var isCompacting by remember(sessionKey, foundObjective?.id) { mutableStateOf(false) }
  var sharedReloadTick by remember(sessionKey, foundObjective?.id) { mutableIntStateOf(0) }
  var sharedFolderState by remember(sessionKey, foundObjective?.id) { mutableStateOf<SharedFolderUiState>(SharedFolderUiState.Loading) }
  val coroutineScope = rememberCoroutineScope()

  val evidenceFold = foundObjective?.let { rememberDetailFold(sessionKey, it, DetailSection.EVIDENCE) }
  val shouldLoadSharedFolder = evidenceFold?.value == true ||
    (foundObjective?.isSwarm == true && foundObjective.results.isEmpty())
  LaunchedEffect(foundObjective?.id, foundObjective?.boardUpdatedAt, sessionKey, fileTransport, sharedReloadTick, shouldLoadSharedFolder) {
    if (!shouldLoadSharedFolder) return@LaunchedEffect
    val obj = foundObjective ?: return@LaunchedEffect
    val transport = fileTransport
    if (transport == null) {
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
      val stillOpen = canMutate && target != null && target.state == "open" && target in foundObjective.followups
      if (!stillOpen) {
        pendingConfirm = null
        pendingDiscardFollowup = null
      }
    }
  }

  LaunchedEffect(foundObjective?.executionMode) {
    if (foundObjective?.isSwarm == true) {
      if (activeInputDialog == DetailInputKind.PLAN || activeInputDialog == DetailInputKind.EXTEND) {
        activeInputDialog = null
      }
      if (pendingConfirm == DetailConfirmKind.HAND_OFF) {
        pendingConfirm = null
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

  fun runMutation(inFollowups: Boolean = false, block: suspend () -> Unit) {
    if (isMutating || session == null || boardController == null) return
    actionError = null
    followupError = null
    actionNotice = null
    coroutineScope.launch {
      try {
        submit(block)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        val message = strings.describeActionError(e)
        if (inFollowups) followupError = message else actionError = message
      }
    }
  }

  val openCommanderChat: (String?) -> Unit = { targetMemberId ->
    if (foundObjective != null && fileTransport != null) {
      commanderChatTargetMemberId = targetMemberId
      commanderChatOpen = true
    }
  }

  if (commanderChatOpen && foundObjective != null && fileTransport != null) {
    val ownerCommodore = remember(commodores, foundObjective.commodoreId) {
      commodores.firstOrNull { it.id == foundObjective.commodoreId }
    }
    CommanderChatScreen(
      session = fileTransport,
      objective = foundObjective,
      commodoreName = commodoreName,
      commodore = ownerCommodore,
      avatarLooks = avatarLooks,
      korean = strings.isKorean,
      reducedMotion = reducedMotion,
      initialTargetMemberId = commanderChatTargetMemberId,
      onBack = { commanderChatOpen = false },
    )
    return
  }

  val drawerOverlayHost = remember(session?.sessionKey, foundObjective?.id) { ObjectiveDrawerOverlayHost() }

  Box(modifier = Modifier.fillMaxSize()) {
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
            text = foundObjective?.let { strings.detailPanelStatus(it) } ?: strings.title,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        },
        actions = {
          if (resolution is ObjectiveDetailResolution.Found) {
            if (fileTransport != null && !resolution.objective.archived) {
              IconButton(
                onClick = { openCommanderChat(null) },
              ) {
                Icon(
                  imageVector = Icons.Outlined.ChatBubbleOutline,
                  contentDescription = if (strings.isKorean) "지휘관 대화" else "Commander chat",
                )
              }
            }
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
            if (canMutate || canArchive) {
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
                    val allowedActions = foundObjective.allowedDetailActions()
                    if (allowedActions.showEdit) {
                      DropdownMenuItem(
                        text = { Text(strings.editObjectiveAction) },
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.EDIT
                        },
                      )
                    }
                    if (allowedActions.showPlan) {
                      DropdownMenuItem(
                        text = { Text(if (foundObjective.commanderStarted) strings.replanAction else strings.planAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.PLAN
                        },
                      )
                    }
                    if (allowedActions.showSteer) {
                      DropdownMenuItem(
                        text = { Text(strings.steerAction) },
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.STEER
                        },
                      )
                    }
                    if (allowedActions.showHandOff) {
                      DropdownMenuItem(
                        text = { Text(strings.handOffAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.HAND_OFF
                        },
                      )
                    }
                    if (allowedActions.showComplete && foundObjective.criteriaProposals.isEmpty() && !foundObjective.hasPendingEdits) {
                      DropdownMenuItem(
                        text = { Text(strings.completeAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.COMPLETE
                        },
                      )
                    }
                    if (allowedActions.showExtend) {
                      DropdownMenuItem(
                        text = { Text(strings.extendAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          activeInputDialog = DetailInputKind.EXTEND
                        },
                      )
                    }
                    if (allowedActions.showReopen) {
                      DropdownMenuItem(
                        text = { Text(strings.reopenAction) },
                        enabled = !busy,
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.REOPEN
                        },
                      )
                    }
                    if (allowedActions.showStop) {
                      DropdownMenuItem(
                        text = { Text(strings.stopAction, color = MaterialTheme.colorScheme.error) },
                        onClick = {
                          overflowMenuOpen = false
                          pendingConfirm = DetailConfirmKind.STOP
                        },
                      )
                    }
                    val compactable = foundObjective.compactableSessionCount()
                    DropdownMenuItem(
                      text = {
                        Column {
                          Text(if (strings.isKorean) "컨텍스트 압축" else "Compact context")
                          if (compactable == 0) {
                            Text(
                              text = if (strings.isKorean) "압축할 세션이 없어요" else "No sessions to compact",
                              style = MaterialTheme.typography.labelSmall,
                              color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                          }
                        }
                      },
                      enabled = compactable > 0 && !isCompacting && !isMutating,
                      onClick = {
                        overflowMenuOpen = false
                        pendingConfirm = DetailConfirmKind.COMPACT
                      },
                    )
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
    // B-16 bottom follow-up composer & collapsible goal chat drawer (never auto-opened on entry).
    bottomBar = {
      if (foundObjective != null && session != null && !foundObjective.archived && reviewHeader == null) {
        ObjectiveDetailBottomConversationDock(
          session = session,
          objective = foundObjective,
          commodoreName = commodoreName,
          commodores = commodores,
          activeObjectives = activeObjectives,
          avatarLooks = avatarLooks,
          korean = strings.isKorean,
          overlayHost = drawerOverlayHost,
        )
      }
    },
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
        val canAttach = canMutate && !objective.isDone
        val hasBrief = objective.hasBrief || canAttach
        val imageActions = if (canAttach) key(sessionKey, objective.id) {
          rememberBriefImageActions(
            objective, session, boardController, strings, isMutating,
            submit = { block -> submit(block) },
            onClearError = { onSubmission?.invoke(ReviewSubmission.IDLE) },
          )
        } else null
        val retroSources = remember(objective.retrospectiveRefs) {
          objective.retrospectiveRefs.groupBy { it.sourceObjectiveId }
        }
        var retroRefsOpen by rememberDetailFold(sessionKey, objective, DetailSection.RETRO_REFS)
        val hasFollowups = objective.followups.isNotEmpty() || objective.followupBatchItems.isNotEmpty()
        val editableRoster = canMutate && !objective.isDone
        val missionStates = remember(objective, sessions) { objective.missionStates(sessions) }
        val numbered = remember(objective.missions) { objective.missions.withIndex().associateBy { it.value.id } }
        val hasReviewActions = canMutate || "review" in objective.livePersonHoldTargets
        val returnHold: (String) -> Unit = { target ->
          pendingReturnHoldTarget = target
          pendingConfirm = DetailConfirmKind.RETURN_HOLD
        }
        val hasProposals = objective.criteriaProposals.isNotEmpty()
        val showFeedback = (actionError != null && pendingConfirm == null && editingNote == null) || actionNotice != null
        val focused = objective.missions.indexOfFirst { it.id == focusMissionId }
        var briefOpen by rememberDetailFold(sessionKey, objective, DetailSection.BRIEF)
        var membersOpen by rememberDetailFold(sessionKey, objective, DetailSection.MEMBERS, objective.hasRosterWarning)
        var criteriaOpen by rememberDetailFold(
          sessionKey, objective, DetailSection.CRITERIA, hasProposals || "criteria" in objective.livePersonHoldTargets,
        )
        var missionsOpen by rememberDetailFold(sessionKey, objective, DetailSection.MISSIONS, focused >= 0)
        var followupOpen by rememberDetailFold(
          sessionKey, objective, DetailSection.FOLLOWUP, "followup" in objective.livePersonHoldTargets,
        )
        val evidenceOpen = evidenceFold?.value == true
        LaunchedEffect(focusMissionId, objective.id, focused) {
          if (focused < 0) return@LaunchedEffect
          missionsOpen = true
          val preceding = listOf(
            showFeedback, hasProposals, hasReviewActions, hasBrief, objective.criteria.isNotEmpty(),
          ).count { it }
          val retroCount = if (retroSources.isEmpty()) 0 else 1 + if (retroRefsOpen) retroSources.size else 0
          // Hero, roster and missions header are always present for a focused mission.
          listState.scrollToItem(3 + preceding + retroCount + focused)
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
              // Who is waiting and what they asked, read-only; talking goes to the commander chat or owning commodore.
              if (waitingSession != null && !objective.archived) {
                ObjectiveWaitingInfo(
                  session = waitingSession,
                  objective = objective,
                  korean = strings.isKorean,
                  onTalk = onTalkToCommodore,
                  onAnswerInChat = { sessionId, isCommander ->
                    openCommanderChat(if (isCommander) null else sessionId)
                  },
                )
              }
              DetailHeroHeader(
                objective = objective,
                commodoreName = commodoreName,
                theaterName = theaterNames[objective.theaterId],
                strings = strings,
                showReadOnlyBadge = !canMutate,
              )
            }

            if (actionError != null && pendingConfirm == null && editingNote == null) {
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

            if (hasProposals) {
              item(key = "proposals_section") {
                DetailProposalsSection(
                  objective = objective,
                  strings = strings,
                  canMutate = canMutate && !objective.isDone,
                  isMutating = isMutating,
                  onReturn = returnHold,
                  onNote = { proposal ->
                    actionError = null
                    editingNote = proposal
                  },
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

            if (hasReviewActions) {
              item(key = "action_bar") {
                DetailHoldAction(objective, "review", canMutate, isMutating, strings, returnHold)
                if (canMutate) DetailActionBar(
                  objective = objective,
                  launchAvailable = boardController.isLaunchAvailable(objective.commodoreId),
                  isMutating = isMutating,
                  strings = strings,
                  busy = busy,
                  onCommanderChat = if (fileTransport != null && !objective.archived) ({ openCommanderChat(null) }) else null,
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

            if (hasBrief) {
              item(key = "overview") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  val imageCount = objective.attachments.size
                  DetailFoldHeader(
                    strings.sectionOverview, strings, briefOpen,
                    if (imageCount == 0) null else if (strings.isKorean) "이미지 ${imageCount}장" else "$imageCount images",
                  ) { briefOpen = !briefOpen }
                  if (briefOpen) {
                    objective.followupOrigin?.let { FollowupOriginBanner(it, strings, openRelated) }
                    if (objective.note.isNotBlank()) MarkdownBody(
                      text = objective.note,
                      style = MaterialTheme.typography.bodyMedium,
                      color = MaterialTheme.colorScheme.onSurface,
                    )
                    BriefImageStrip(objective, fileTransport, strings, imageActions) {
                      activeViewerTarget = ObjectiveViewerTarget.BriefImage(it)
                    }
                  }
                }
              }
            }

            if (retroSources.isNotEmpty()) {
              item(key = "retro_refs") {
                DetailFoldHeader(
                  if (strings.isKorean) "반영된 지난 아쉬움" else "Applied lessons",
                  strings, retroRefsOpen, objective.retrospectiveRefs.size.toString(),
                ) { retroRefsOpen = !retroRefsOpen }
              }
              if (retroRefsOpen) retroSources.forEach { (source, refs) ->
                item(key = "retro_source:$source") {
                  AppliedRetroSource(objective.selectionKey, refs, fileTransport, strings, sharedReloadTick, openRelated)
                }
              }
            }

            item(key = "members") {
              val label = if (objective.isSolo) strings.commanderRole else if (strings.isKorean) "구성원" else "Members"
              DetailFoldHeader(
                label, strings, membersOpen,
                if (objective.hasRosterWarning) (if (strings.isKorean) "확인 필요" else "Needs attention")
                else if (objective.isSolo) null else (objective.members.size + 1).toString(),
              ) { membersOpen = !membersOpen }
              if (membersOpen) {
                ObjectiveRosterSection(
                  objective, sessions, strings, launchRoster.groups.orEmpty(), editableRoster, isMutating,
                  onEdit = { rosterEditor = it },
                  onCancelNext = { memberId ->
                    runMutation {
                      boardController!!.changeRoster(session!!, objective.selectionKey, RosterChange.CancelNext(memberId))
                    }
                  },
                  avatarLooks = avatarLooks,
                  onChat = if (fileTransport != null && !objective.archived) openCommanderChat else null,
                )
              }
            }

            if (objective.criteria.isNotEmpty()) {
              item(key = "criteria_section") {
                DetailFoldHeader(
                  strings.sectionCriteria, strings, criteriaOpen,
                  strings.criteriaCountMeta(objective.criteriaMetCount, objective.criteriaTotalCount),
                ) { criteriaOpen = !criteriaOpen }
                if (criteriaOpen) DetailCriteriaSection(objective.criteria, objective.criteriaMetCount, strings)
              }
            }

            if (objective.missions.isNotEmpty()) {
              item(key = "missions_header") {
                DetailFoldHeader(
                  strings.sectionMissions, strings, missionsOpen,
                  strings.missionsSummary(objective.missionsDoneCount, objective.missionsTotalCount),
                ) { missionsOpen = !missionsOpen }
              }
              if (missionsOpen) itemsIndexed(
                items = objective.missions,
                key = { _, mission -> "mission:${mission.id}" },
              ) { index, mission ->
                DetailMissionRow(
                  focused = focusMissionId == mission.id,
                  index = index + 1,
                  mission = mission,
                  status = missionStates.getValue(mission.id),
                  numbered = numbered,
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

            val swarmSharedOnly = objective.isSwarm && objective.results.isEmpty()
            if (objective.results.isNotEmpty() || fileTransport != null) {
              item(key = "evidence_header") {
                val sharedCountMeta = if (swarmSharedOnly) {
                  val loaded = sharedFolderState as? SharedFolderUiState.Loaded
                  when {
                    loaded == null -> null
                    loaded.list.entries.isNotEmpty() -> loaded.list.entries.size.toString()
                    !evidenceOpen -> if (strings.isKorean) "없음" else "None"
                    else -> null
                  }
                } else null
                DetailFoldHeader(
                  if (swarmSharedOnly) strings.sectionSharedFolder
                  else if (strings.isKorean) "증거 · 공유 폴더" else "Evidence and shared folder",
                  strings,
                  evidenceOpen,
                  meta = sharedCountMeta,
                ) { evidenceFold?.value = !evidenceOpen }
              }
            }
            if (evidenceOpen && objective.results.isNotEmpty()) {
              item(key = "results_section") {
                DetailResultsSection(
                  results = objective.results,
                  missions = numbered,
                  strings = strings,
                  onOpenResult = { entry ->
                    activeViewerTarget = ObjectiveViewerTarget.Result(entry)
                  },
                )
              }
            }

            if (evidenceOpen && fileTransport != null) {
              item(key = "shared_folder_section") {
                DetailSharedFolderSection(
                  state = sharedFolderState,
                  strings = strings,
                  onRetry = { sharedReloadTick += 1 },
                  onOpenEntry = { entry ->
                    activeViewerTarget = ObjectiveViewerTarget.SharedFile(entry)
                  },
                  showHeader = !swarmSharedOnly,
                  emptyText = if (swarmSharedOnly) {
                    if (strings.isKorean) "없음" else "None"
                  } else {
                    strings.sharedFolderEmpty
                  },
                )
              }
            }

            if (objective.handoff != null || hasFollowups) {
              item(key = "followup_header") {
                DetailFoldHeader(
                  if (strings.isKorean) "회고 · 후속 후보" else "Retrospective and follow-ups",
                  strings, followupOpen,
                ) { followupOpen = !followupOpen }
              }
              if (followupOpen && objective.handoff != null) {
                item(key = "retro") { DetailRetroSection(objective.handoff, strings) }
              }
              followupError?.let { error ->
                item(key = "followup_error") {
                  ActionFeedbackBanner(error, isError = true) {
                    followupError = null
                    onSubmission?.invoke(ReviewSubmission.IDLE)
                  }
                }
              }
              if (hasFollowups && (followupOpen || "followup" in objective.livePersonHoldTargets)) {
                item(key = "followups_section") {
                  DetailFollowupsSection(
                    objective = objective,
                    canMutate = canMutate,
                    isMutating = isMutating,
                    strings = strings,
                    onReturn = returnHold,
                    picks = picks,
                    onPicks = { picks = it },
                    onAdopt = {
                      val request = picks
                      runMutation(inFollowups = true) {
                        boardController!!.adoptFollowups(
                          session!!, objective.selectionKey, request.adoptBatch, request.selected.toList(),
                        )
                        picks = FollowupPicks()
                      }
                    },
                    onDiscard = { candidate ->
                      pendingDiscardFollowup = candidate
                      pendingConfirm = DetailConfirmKind.DISCARD_FOLLOWUP
                    },
                    onRetry = { batchItem ->
                      runMutation(inFollowups = true) {
                        boardController!!.retryFollowup(
                          session!!, objective.selectionKey, batchItem.batchId, batchItem.candidateId,
                        )
                      }
                    },
                    onOpen = openRelated,
                  )
                }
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
  drawerOverlayHost.active?.invoke()
  }

  val editor = rosterEditor
  if (editor != null && canMutate && !foundObjective.isDone) {
    RosterEditorSheet(
      editor = editor,
      roster = launchRoster,
      strings = strings,
      sending = isMutating,
      onDismiss = {
        rosterEditor = null
        onSubmission?.invoke(ReviewSubmission.IDLE)
      },
      onSave = { change ->
        submit {
          boardController.changeRoster(session, foundObjective.selectionKey, change)
          rosterEditor = null
        }
      },
    )
  }

  val relatedId = related.lastOrNull()
  if (relatedId != null && foundObjective != null && fileTransport != null && onOpenRelated == null) {
    RelatedObjectiveDialog(
      target = ObjectiveSelectionKey(foundObjective.commodoreId, relatedId),
      transport = fileTransport,
      controller = boardController.takeIf { session != null },
      commodoreName = commodoreName,
      theaterNames = theaterNames,
      strings = strings,
      reducedMotion = reducedMotion,
      onTalk = onTalkToCommodore,
      onOpen = openRelated,
      onBack = { related = related.dropLast(1) },
    )
  }

  val note = editingNote
  if (note != null && foundObjective != null && canMutate && !foundObjective.isDone) {
    ProposalNoteDialog(
      proposal = note,
      strings = strings,
      sending = isMutating,
      error = actionError,
      onDismiss = {
        editingNote = null
        actionError = null
        onSubmission?.invoke(ReviewSubmission.IDLE)
      },
      onSave = { annotation ->
        runMutation {
          boardController!!.annotateCriterionProposal(session!!, foundObjective.selectionKey, note.id, annotation)
          editingNote = null
        }
      },
    )
  }

  val viewer = activeViewerTarget
  if (foundObjective != null && viewer != null) {
    ObjectiveFileViewerDialog(
      objectiveId = foundObjective.id,
      target = viewer,
      targets = when (viewer) {
        is ObjectiveViewerTarget.BriefImage -> foundObjective.attachments.map { ObjectiveViewerTarget.BriefImage(it) }
        is ObjectiveViewerTarget.Result -> foundObjective.results.map { ObjectiveViewerTarget.Result(it) }
        is ObjectiveViewerTarget.SharedFile -> ObjectiveFilesContract.groupSharedFolderEntries(
          (sharedFolderState as? SharedFolderUiState.Loaded)?.list?.entries.orEmpty(),
        ).flatMap { group -> group.entries.map { ObjectiveViewerTarget.SharedFile(it) } }
      },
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
        strings.stopConfirmMessage(foundObjective.members.size),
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
      DetailConfirmKind.COMPACT -> {
        val count = foundObjective.compactableSessionCount()
        Quad(
          if (strings.isKorean) "컨텍스트를 압축할까요?" else "Compact context?",
          if (strings.isKorean) "지휘관과 구성원 세션 ${count}곳에 /compact를 보냅니다. 이전 대화는 요약된 형태로만 이어져요."
          else "Send /compact to $count sessions (commander and members). Earlier messages will continue only in summarized form.",
          if (strings.isKorean) "압축" else "Compact",
          false,
        )
      }
    }
    val openFollowups = remember(foundObjective.id, foundObjective.followups) {
      foundObjective.followups.filter { it.state == "open" }
    }
    val completing = pendingConfirm == DetailConfirmKind.COMPLETE
    val staleSelection = completing && picks.stale(openFollowups)
    val cannotComplete = completing && (foundObjective.isDone || !foundObjective.awaitingReview ||
      foundObjective.hasPendingEdits || foundObjective.criteriaProposals.isNotEmpty())
    val blockedByTurn = busy && pendingConfirm in setOf(
      DetailConfirmKind.COMMENCE, DetailConfirmKind.HAND_OFF, DetailConfirmKind.COMPLETE, DetailConfirmKind.REOPEN,
    )
    val proposalStale = when (pendingConfirm) {
      DetailConfirmKind.APPROVE -> foundObjective.isDone || pendingProposal == null || pendingProposal !in foundObjective.criteriaProposals
      DetailConfirmKind.APPROVE_ALL -> foundObjective.isDone || pendingProposals != foundObjective.criteriaProposals
      else -> false
    }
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
          if (staleSelection) StaleFollowupNotice(strings, !isMutating) { picks = FollowupPicks() }
          if (completing && openFollowups.isNotEmpty()) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
              text = strings.completeFollowupsLabel,
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            openFollowups.forEach { candidate ->
              key(candidate.id) {
                FollowupChoice(candidate, strings, candidate.id in picks.selected, !isMutating,
                  onToggle = { picks = picks.toggle(candidate) })
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(
          enabled = !isMutating && !blockedByTurn && !proposalStale && !staleSelection && !cannotComplete &&
            (if (pendingConfirm == DetailConfirmKind.ARCHIVE) canArchive else canMutate),
          onClick = {
            val kind = pendingConfirm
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
                val request = picks
                boardController!!.completeObjective(
                  session!!,
                  foundObjective.selectionKey,
                  batchId = request.completeBatch.takeIf { request.selected.isNotEmpty() },
                  followups = request.selected.toList(),
                )
                picks = FollowupPicks()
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
                if (canMutate && candidate != null && candidate.state == "open" && candidate in foundObjective.followups) {
                  runMutation {
                    boardController!!.discardFollowup(
                      session!!,
                      foundObjective.selectionKey,
                      candidateId = candidate.id,
                    )
                    if (candidate.id in picks.selected) picks = picks.toggle(candidate)
                  }
                }
              }
              DetailConfirmKind.COMPACT -> {
                if (canMutate && !isCompacting) {
                  pendingConfirm = null
                  isCompacting = true
                  actionError = null
                  actionNotice = null
                  coroutineScope.launch {
                    try {
                      val result = CommanderChatApi.compact(
                        session = session!!,
                        objectiveId = foundObjective.id,
                        language = strings.languageCode,
                      )
                      val summary = CommanderChatProtocol.formatCompactResult(result, strings.isKorean)
                      if (result.requested == 0) actionError = summary else actionNotice = summary
                    } catch (e: CancellationException) {
                      throw e
                    } catch (e: Throwable) {
                      actionError = e.toCommanderChatError(strings.isKorean, CommanderChatFallbackError.COMPACT)
                    } finally {
                      isCompacting = false
                    }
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

  if (foundObjective != null && activeInputDialog != null && canMutate &&
    (!foundObjective.isDone || activeInputDialog == DetailInputKind.EXTEND)) {
    val dismissInput: () -> Unit = {
      activeInputDialog = null
      onSubmission?.invoke(ReviewSubmission.IDLE)
    }
    when (activeInputDialog!!) {
      DetailInputKind.EDIT -> ObjectiveEditDialog(
        initialTitle = foundObjective.title,
        initialNote = foundObjective.note,
        initialToday = foundObjective.today,
        initialDueDate = foundObjective.dueDate,
        busy = busy,
        strings = strings,
        onDismiss = dismissInput,
        onSave = { title, note, today, date ->
          submit {
            boardController.patchObjective(
              session, foundObjective.selectionKey, title = title, note = note,
              today = today.takeIf { it != foundObjective.today },
              dueDate = DueDateChange(date).takeIf { date != foundObjective.dueDate },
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
    if (!objective.isSolo) add(strings.membersCount(objective.members.size + 1))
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
    SwarmTitleText(
      title = objective.title,
      isSwarm = objective.isSwarm,
      style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onBackground,
      korean = strings.isKorean,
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
private fun DetailCriteriaSection(
  criteria: List<ObjectiveCriterionItem>,
  metCount: Int,
  strings: ObjectivesStrings,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    LinearProgressIndicator(
      progress = { metCount.toFloat() / criteria.size },
      modifier = Modifier.fillMaxWidth().semantics { stateDescription = strings.criteriaProgress(metCount, criteria.size) },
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
            text = objectiveLinks(criterion.text),
            style = MaterialTheme.typography.bodyMedium,
            color = if (criterion.isMet) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onBackground,
          )
          Text(
            text = criterion.sourceLabel(strings.isKorean),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          val evidence = criterion.metEvidence?.trim()
          if (!evidence.isNullOrEmpty()) {
            Text(
              text = objectiveLinks(strings.criterionEvidence(evidence)),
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
  onReturn: (String) -> Unit,
  onNote: (ObjectiveProposalItem) -> Unit,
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
    DetailHoldAction(objective, "criteria", canMutate, isMutating, strings, onReturn)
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
            text = objectiveLinks(targetText),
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
            text = objectiveLinks(bodyText),
            style = MaterialTheme.typography.bodyMedium,
            textDecoration = if (proposal.kind == "retire") TextDecoration.LineThrough else null,
            color = MaterialTheme.colorScheme.onBackground,
          )
        }
        if (!proposal.reason.isNullOrBlank()) {
          Text(
            text = objectiveLinks(proposal.reason),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        proposal.annotation?.let { memo ->
          Text(
            text = objectiveLinks(if (strings.isKorean) "메모 · $memo" else "Note · $memo"),
            style = MaterialTheme.typography.bodySmall,
          )
        }
        if (canMutate && onApprove != null && onReject != null) {
          Row(
            modifier = Modifier.padding(top = 6.dp).horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            val noteLabel = when {
              proposal.annotation == null -> if (strings.isKorean) "메모" else "Add note"
              else -> if (strings.isKorean) "메모 수정" else "Edit note"
            }
            DetailActionButton(noteLabel, !isMutating) { onNote(proposal) }
            DetailActionButton(strings.rejectProposal, !isMutating) { onReject(proposal.id) }
            DetailActionButton(strings.approveProposal, !isMutating, primary = true) { onApprove(proposal.id) }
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
  missions: Map<String, IndexedValue<ObjectiveMissionItem>>,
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
          entry.sourceMissionId?.let { missions[it] }?.let { source ->
            Text(
              "#${source.index + 1} ${source.value.displayTitle}",
              style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary,
            )
          }
          if (entry is ObjectiveResultItem.PullRequest) {
            entry.observationLines(strings).forEach { line ->
              Text(
                line, style = MaterialTheme.typography.bodySmall,
                color = if (entry.observationError != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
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
private fun DetailRetroSection(handoff: ObjectiveHandoffItem, strings: ObjectivesStrings) {
  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    SectionHeader(title = strings.sectionRetrospective, trailing = null)
    if (!handoff.byCommander || (handoff.wentWell.isEmpty() && handoff.fellShort.isEmpty())) {
      val ko = strings.isKorean
      val name = handoff.by.label(ko)
      val caption = when {
        handoff.by.kind == "human" -> if (ko) "직접 검토로 넘김 · 회고 없음" else "Sent to review by hand · no retrospective"
        ko -> "$name 인계 · 회고 없음"
        else -> "$name sent it to review · no retrospective"
      }
      Text(caption, style = MaterialTheme.typography.bodySmall)
      return@Column
    }
    if (handoff.wentWell.isNotEmpty()) RetroPairBlock(strings.retroWentWell, handoff.wentWell)
    if (handoff.fellShort.isNotEmpty()) RetroPairBlock(strings.retroFellShort, handoff.fellShort)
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
          text = objectiveLinks(pair.point),
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurface,
        )
        if (pair.aside.isNotBlank()) {
          Text(
            text = objectiveLinks(pair.aside),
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
  onCommanderChat: (() -> Unit)? = null,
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
  val ready = !isMutating && !busy
  val canLaunch = ready && launchAvailable
  val allowedActions = objective.allowedDetailActions()
  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(
      modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (onCommanderChat != null) {
        DetailActionButton(
          label = if (strings.isKorean) "지휘관 대화" else "Commander chat",
          enabled = !isMutating,
          onClick = onCommanderChat,
        )
      }
      if (allowedActions.showCommenceOrResume) {
        DetailActionButton(
          if (isResume) strings.resumeAction else strings.commenceAction,
          canLaunch && !hasProposals, primary = !objective.hasPendingEdits, onClick = onCommence,
        )
      }
      if (!objective.isDone && objective.hasPendingEdits) {
        DetailActionButton(
          strings.steerAction, !isMutating && !hasProposals && launchAvailable, primary = true, onClick = onSteer,
        )
      }
      if (allowedActions.showPlan) {
        DetailActionButton(if (objective.commanderStarted) strings.replanAction else strings.planAction, canLaunch, onClick = onPlan)
      }
      if (allowedActions.showHandOff) DetailActionButton(strings.handOffAction, ready, onClick = onHandOff)
      if (allowedActions.showComplete) {
        DetailActionButton(
          strings.completeAction, ready && !hasProposals && !objective.hasPendingEdits,
          primary = !objective.hasPendingEdits, onClick = onComplete,
        )
      }
      if (allowedActions.showStop) DetailActionButton(strings.stopAction, !isMutating, danger = true, onClick = onStop)
      if (allowedActions.showExtend) {
        DetailActionButton(strings.extendAction, canLaunch, onClick = onExtend)
      }
    }
    val reason = when {
      objective.isDone || hasProposals -> null
      objective.awaitingReview -> strings.steerRequiredReason.takeIf { objective.hasPendingEdits }
      !launchAvailable -> strings.launchUnavailableReason
      else -> null
    }
    if (reason != null) Text(reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

@Composable
private fun DetailActionButton(
  label: String,
  enabled: Boolean,
  primary: Boolean = false,
  danger: Boolean = false,
  onClick: () -> Unit,
) {
  val padding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)
  val content: @Composable () -> Unit = {
    Text(
      label, style = MaterialTheme.typography.labelLarge,
      color = if (danger && enabled) MaterialTheme.colorScheme.error else androidx.compose.material3.LocalContentColor.current,
    )
  }
  if (primary) {
    Button(onClick, enabled = enabled, shape = CircleShape, contentPadding = padding) { content() }
  } else {
    OutlinedButton(onClick, enabled = enabled, shape = CircleShape, contentPadding = padding) { content() }
  }
}

@Composable
internal fun DetailHoldAction(
  objective: ObjectiveItem,
  target: String,
  canMutate: Boolean,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  onReturn: (String) -> Unit,
) {
  if (target !in objective.livePersonHoldTargets) return
  val reason = objective.livePersonHoldReasons[target]?.trim()?.takeIf { it.isNotEmpty() }
  val repeated = target == "criteria" && objective.criteriaProposals.any { it.reason?.trim() == reason }
  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    if (reason != null && !repeated) {
      Text(objectiveLinks(reason), style = MaterialTheme.typography.bodyMedium)
    }
    if (canMutate) DetailActionButton(strings.returnToCommodoreAction, !isMutating) { onReturn(target) }
  }
}

@Composable
private fun ObjectiveEditDialog(
  initialTitle: String,
  initialNote: String,
  initialToday: Boolean,
  initialDueDate: String?,
  busy: Boolean,
  strings: ObjectivesStrings,
  onDismiss: () -> Unit,
  onSave: suspend (title: String, note: String, today: Boolean, date: String?) -> Unit,
) {
  var title by rememberSaveable { mutableStateOf(initialTitle) }
  var note by rememberSaveable { mutableStateOf(initialNote) }
  var today by rememberSaveable { mutableStateOf(initialToday) }
  var dueDate by rememberSaveable { mutableStateOf(initialDueDate) }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  val scope = rememberCoroutineScope()
  val canSave = !submitting && title.trim().isNotEmpty() && (!busy || (today == initialToday && dueDate == initialDueDate))

  AlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(strings.editObjectiveTitle) },
    text = {
      Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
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
        DueDateField(dueDate, strings, !submitting && !busy) { dueDate = it }
        if (busy) {
          Text(
            if (strings.isKorean) "실행 중에는 마감일과 오늘 설정을 바꿀 수 없습니다."
            else "Due date and Today are locked during a turn.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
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
              onSave(title, note, today, dueDate)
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
