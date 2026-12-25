package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.material3.HorizontalDivider
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Settings
import com.dotobokuri.fleet.nativeapp.ui.FleetMark
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetRowMark
import com.dotobokuri.fleet.nativeapp.ui.label
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import com.dotobokuri.fleet.nativeapp.admiral.admiralEntry
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Circle
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.attention.AttentionCountBadge
import com.dotobokuri.fleet.nativeapp.attention.AttentionReturnOrigin
import com.dotobokuri.fleet.nativeapp.attention.AttentionSplitSummarySection
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarLayout
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarSection
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.presence.DrawerConnectedDevicesRow
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceHomeRow
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceStrings
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceSummary
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun HomeGlassDrawerOverlay(
  admiralNav: com.dotobokuri.fleet.nativeapp.admiral.AdmiralNavigation?,
  progress: () -> Float,
  drawerWidthDp: Dp,
  reducedMotion: Boolean,
  activeTab: HomeTab,
  selectedCommodoreId: String?,
  commodores: List<CommodoreItem>,
  drawerListState: LazyListState,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onClose: () -> Unit,
  onSelectHome: () -> Unit,
  onSelectMore: () -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onOpenSearch: () -> Unit,
  onOpenSettings: (() -> Unit)?,
  taskForces: List<TaskForceSummary> = emptyList(),
  selectedTaskForceId: String? = null,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  onSelectTaskForce: ((TaskForceSummary) -> Unit)? = null,
  connectedDeviceCount: Int? = null,
  onOpenConnectedDevices: (() -> Unit)? = null,
  onOpenFlow: (() -> Unit)? = null,
  sidebarLayout: CommodoreSidebarLayout = CommodoreSidebarLayout.EMPTY,
  canManageSidebar: Boolean = false,
  onLongPressCommodore: ((CommodoreItem) -> Unit)? = null,
  onToggleSectionCollapse: ((sectionId: String?, collapsed: Boolean) -> Unit)? = null,
  onManageSection: ((CommodoreSidebarSection) -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val sidebarLabels = remember(isKorean) { HomeSidebarLabels(isKorean) }
  val sidebarBuckets = remember(sidebarLayout, commodores) {
    HomeSidebarLayoutLogic.buildBuckets(sidebarLayout, commodores)
  }
  val tfStrings = TaskForceStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale())
  val memberNameById = remember(commodores) { commodores.associate { it.id to it.name } }
  val drawerWidthPx = with(LocalDensity.current) { drawerWidthDp.toPx() }
  val counts = LocalAttentionUiBridge.current?.counts

  Box(modifier = modifier.fillMaxSize()) {
    Box(
      modifier = Modifier
        .fillMaxSize()
        .graphicsLayer { alpha = progress().coerceIn(0f, 1f) }
        .background(tokens.scrim)
        .clickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
          onClickLabel = if (isKorean) "탐색 서랍 닫기" else "Close navigation drawer",
          onClick = onClose,
        ),
    )

    // One opaque surface: no rim, shadow or wash of its own.
    Column(
      modifier = Modifier
        .width(drawerWidthDp)
        .fillMaxHeight()
        .graphicsLayer {
          val clampedProgress = progress().coerceIn(0f, 1f)
          if (reducedMotion) alpha = clampedProgress
          else translationX = -drawerWidthPx * (1f - clampedProgress)
        }
        .background(tokens.surfacePanel)
        .statusBarsPadding()
        .navigationBarsPadding(),
    ) {
      Spacer(Modifier.height(8.dp))
      DrawerDestination(Icons.Outlined.Home, HomeTab.HOME.label(isKorean), activeTab == HomeTab.HOME, onSelectHome)
      if (onOpenFlow != null) {
        DrawerDestination(
          Icons.Outlined.TrackChanges, if (isKorean) "플로우" else "Flow", false, onOpenFlow,
          needsYou = (counts?.flowAttention ?: 0) > 0,
        )
      }
      DrawerDestination(
        Icons.Outlined.GridView, HomeTab.MORE.label(isKorean), activeTab == HomeTab.MORE, onSelectMore,
        needsYou = (counts?.approvalsOnly ?: 0) > 0,
      )
      HorizontalDivider(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), thickness = 0.5.dp, color = tokens.hairline)

      LazyColumn(
        state = drawerListState,
        modifier = Modifier.weight(1f).fillMaxWidth(),
        contentPadding = PaddingValues(bottom = 16.dp),
      ) {
        admiralEntry(admiralNav)
        sidebarBuckets.forEach { bucket ->
          if (bucket.showHeader) {
            val secId = bucket.section?.id
            item(key = "__drawer_sec_${secId ?: "__none__"}__") {
              SidebarSectionHeaderRow(
                section = bucket.section,
                collapsed = bucket.collapsed,
                compact = true,
                canManage = canManageSidebar,
                labels = sidebarLabels,
                onToggleCollapse = { onToggleSectionCollapse?.invoke(secId, !bucket.collapsed) },
                onManageSection = onManageSection,
              )
            }
          }
          if (!bucket.collapsed) {
            items(items = bucket.items, key = { it.id }) { commodore ->
              HomeCommodoreRow(
                commodore = commodore,
                isSelected = selectedTaskForceId == null && commodore.id == selectedCommodoreId,
                commodoreAvatar = commodoreAvatar,
                onClick = { onSelectCommodore(commodore) },
                onLongClick = onLongPressCommodore?.let { handler -> { handler(commodore) } },
              )
            }
          }
        }
        if (onSelectTaskForce != null) {
          items(items = taskForces, key = { "tf:${it.id}" }) { tf ->
            TaskForceHomeRow(
              summary = tf,
              avatarLooks = avatarLooks,
              memberName = { id -> memberNameById[id] ?: tfStrings.commodoreFallback },
              onClick = { onSelectTaskForce(tf) },
              selected = tf.id == selectedTaskForceId,
              strings = tfStrings,
            )
          }
        }
      }

      if (connectedDeviceCount != null && connectedDeviceCount > 0 && onOpenConnectedDevices != null) {
        DrawerDestination(Icons.Outlined.Devices, if (isKorean) "접속 기기" else "Connected devices", false, onOpenConnectedDevices)
      }
      DrawerDestination(Icons.Rounded.Search, if (isKorean) "검색" else "Search", false, onOpenSearch)
      if (onOpenSettings != null) {
        DrawerDestination(Icons.Outlined.Settings, if (isKorean) "설정" else "Settings", false, onOpenSettings)
      }
      Spacer(Modifier.height(8.dp))
    }
  }
}

@Composable
private fun DrawerDestination(
  icon: ImageVector,
  label: String,
  isSelected: Boolean,
  onClick: () -> Unit,
  needsYou: Boolean = false,
) {
  val korean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  FleetRow(
    title = label,
    onClick = onClick,
    isSelected = isSelected,
    leading = {
      Box(Modifier.size(36.dp), contentAlignment = Alignment.Center) {
        Icon(icon, null, Modifier.size(24.dp), tint = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current.textPrimary)
      }
    },
    trailing = if (needsYou) ({ FleetRowMark(FleetMark.NEEDS_YOU, FleetMark.NEEDS_YOU.label(korean)) }) else null,
  )
}

internal fun filterHomeCommodores(
  commodores: List<CommodoreItem>,
  query: String,
  isKorean: Boolean = true,
): List<CommodoreItem> {
  val trimmed = query.trim()
  if (trimmed.isEmpty()) return commodores
  return commodores.filter { item ->
    item.name.contains(trimmed, ignoreCase = true) ||
      item.preview?.contains(trimmed, ignoreCase = true) == true ||
      item.status.label(isKorean).contains(trimmed, ignoreCase = true)
  }
}

@Composable
internal fun HomeSearchOverlay(
  query: String,
  commodores: List<CommodoreItem>,
  selectedCommodoreId: String?,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onQueryChange: (String) -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onClose: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val focusRequester = remember { FocusRequester() }
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current

  val filtered = remember(query, commodores, isKorean) { filterHomeCommodores(commodores, query, isKorean) }

  LaunchedEffect(Unit) {
    focusRequester.requestFocus()
    keyboardController?.show()
  }

  DisposableEffect(Unit) {
    onDispose {
      keyboardController?.hide()
      focusManager.clearFocus(force = true)
    }
  }

  Surface(
    modifier = modifier.fillMaxSize(),
    color = palette.canvas,
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding()
        .imePadding(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        HomeFloatingBackButton(
          onClick = {
            keyboardController?.hide()
            onClose()
          },
          contentDescriptionText = if (isKorean) "검색 닫기" else "Close search",
        )

        Surface(
          modifier = Modifier
            .weight(1f)
            .heightIn(min = 44.dp),
          shape = CircleShape,
          color = palette.subtleSurface,
          border = BorderStroke(1.dp, palette.hairline),
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(start = 14.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(
              imageVector = Icons.Rounded.Search,
              contentDescription = null,
              tint = palette.mutedText,
              modifier = Modifier.size(18.dp),
            )
            Spacer(modifier = Modifier.width(8.dp))
            Box(
              modifier = Modifier
                .weight(1f)
                .padding(vertical = 10.dp),
              contentAlignment = Alignment.CenterStart,
            ) {
              if (query.isEmpty()) {
                Text(
                  text = if (isKorean) "사령관 이름 또는 최근 대화 검색" else "Search Commodores or recent chats",
                  style = MaterialTheme.typography.bodyMedium,
                  color = palette.mutedText,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              BasicTextField(
                value = query,
                onValueChange = onQueryChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = palette.primaryText),
                cursorBrush = SolidColor(palette.primaryText),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                  onSearch = { keyboardController?.hide() },
                ),
                modifier = Modifier
                  .fillMaxWidth()
                  .focusRequester(focusRequester),
              )
            }
            if (query.isNotEmpty()) {
              IconButton(
                onClick = { onQueryChange("") },
                modifier = Modifier
                  .size(36.dp)
                  .semantics { contentDescription = if (isKorean) "검색어 지우기" else "Clear search" },
              ) {
                Icon(
                  imageVector = Icons.Rounded.Close,
                  contentDescription = null,
                  tint = palette.mutedText,
                  modifier = Modifier.size(16.dp),
                )
              }
            }
          }
        }
      }

      Box(
        modifier = Modifier
          .fillMaxWidth()
          .height(0.5.dp)
          .background(palette.hairline),
      )

      if (filtered.isEmpty()) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = if (query.isBlank()) {
              if (isKorean) "표시할 사령관이 없습니다." else "No Commodores to show."
            } else {
              if (isKorean) "일치하는 사령관이 없습니다." else "No matching Commodores."
            },
            style = MaterialTheme.typography.bodyLarge,
            color = palette.mutedText,
          )
        }
      } else {
        LazyColumn(
          modifier = Modifier.fillMaxSize(),
          contentPadding = PaddingValues(vertical = 10.dp),
        ) {
          item(key = "__search_count__") {
            HomeSectionHeader(
              title = if (query.isBlank()) {
                if (isKorean) "전체 사령관 · ${filtered.size}명" else "All Commodores · ${filtered.size}"
              } else {
                if (isKorean) "검색 결과 · ${filtered.size}명" else "Search results · ${filtered.size}"
              },
            )
          }
          items(
            items = filtered,
            key = { it.id },
          ) { commodore ->
            HomeCommodoreRow(
              commodore = commodore,
              isSelected = commodore.id == selectedCommodoreId,
              commodoreAvatar = commodoreAvatar,
              onClick = {
                keyboardController?.hide()
                onSelectCommodore(commodore)
              },
            )
          }
        }
      }
    }
  }
}

internal enum class HomeCreateKind {
  COMMODORE,
  TASK_FORCE,
}

internal class HomeCreationException(message: String) : Exception(message)

internal object HomeCreationApi {
  const val MAX_TASKFORCE_NAME_LENGTH = 40
  const val MAX_TASKFORCE_TOPIC_LENGTH = 4000
  const val MIN_TASKFORCE_MEMBERS = 2
  const val MAX_TASKFORCE_MEMBERS = 32

  private fun parseErrorCode(body: ByteArray, status: Int): String =
    runCatching { JSONObject(body.decodeToString()).optString("error").trim() }
      .getOrNull()
      ?.takeIf { it.isNotEmpty() }
      ?: "http_$status"

  private fun serverErrorMessage(code: String, ko: Boolean): String = when (code) {
    "commodore_unavailable" ->
      if (ko) "지금은 사령관을 만들 수 없습니다." else "Cannot create a Commodore right now."
    "invalid_request" ->
      if (ko) "입력 내용을 다시 확인해 주세요." else "Please check your input."
    else ->
      if (ko) "생성에 실패했습니다 ($code)." else "Creation failed ($code)."
  }

  suspend fun createCommodore(
    session: ConsoleSessionHandle,
    alias: String,
    ko: Boolean,
  ): String {
    val trimmed = alias.trim()
    if (trimmed.isEmpty()) {
      throw HomeCreationException(if (ko) "사령관 이름을 입력해 주세요." else "Enter a Commodore name.")
    }
    val payload = JSONObject().put("alias", trimmed).toString().encodeToByteArray()
    val response = session.post(ConsoleRoute.COMMODORE_CREATE, payload)
    if (response.status != 200) {
      throw HomeCreationException(serverErrorMessage(parseErrorCode(response.body, response.status), ko))
    }
    val createdId = runCatching {
      JSONObject(response.body.decodeToString()).optString("commodoreId").trim()
    }.getOrNull().orEmpty()
    if (createdId.isEmpty()) {
      throw HomeCreationException(if (ko) "서버 응답을 해석할 수 없습니다." else "Could not read the server response.")
    }
    return createdId
  }

  suspend fun createTaskForce(
    session: ConsoleSessionHandle,
    name: String,
    topic: String,
    memberIds: List<String>,
    ko: Boolean,
  ): String {
    val trimmedName = name.trim()
    val trimmedTopic = topic.trim()
    val uniqueMembers = memberIds.distinct()
    if (trimmedName.isEmpty() || trimmedName.length > MAX_TASKFORCE_NAME_LENGTH) {
      throw HomeCreationException(
        if (ko) "태스크포스 이름은 1~40자로 입력해 주세요." else "TaskForce name must be 1–40 characters.",
      )
    }
    if (trimmedTopic.isEmpty() || trimmedTopic.length > MAX_TASKFORCE_TOPIC_LENGTH) {
      throw HomeCreationException(
        if (ko) "태스크포스 주제를 입력해 주세요." else "Enter a TaskForce topic.",
      )
    }
    if (uniqueMembers.size < MIN_TASKFORCE_MEMBERS || uniqueMembers.size > MAX_TASKFORCE_MEMBERS) {
      throw HomeCreationException(
        if (ko) "참여 사령관을 2명 이상 선택해 주세요." else "Select at least 2 Commodores.",
      )
    }
    val membersArray = JSONArray().apply { uniqueMembers.forEach { put(it) } }
    val payload = JSONObject()
      .put("name", trimmedName)
      .put("topic", trimmedTopic)
      .put("members", membersArray)
      .toString()
      .encodeToByteArray()
    val response = session.post(ConsoleRoute.TASK_FORCE_CREATE, payload)
    if (response.status != 200) {
      throw HomeCreationException(serverErrorMessage(parseErrorCode(response.body, response.status), ko))
    }
    val createdId = runCatching {
      JSONObject(response.body.decodeToString())
        .optJSONObject("taskforce")
        ?.optString("id")
        ?.trim()
    }.getOrNull().orEmpty()
    if (createdId.isEmpty()) {
      throw HomeCreationException(if (ko) "서버 응답을 해석할 수 없습니다." else "Could not read the server response.")
    }
    return createdId
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeCreateSheet(
  session: ConsoleSessionHandle,
  commodores: List<CommodoreItem>,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onCreatedCommodore: (String) -> Unit,
  onCreatedTaskForce: (String) -> Unit,
  onDismiss: () -> Unit,
  initialKind: HomeCreateKind = HomeCreateKind.COMMODORE,
  initialMemberIds: List<String> = emptyList(),
) {
  val context = LocalContext.current
  val spec = remember(context) { MongleSharedRenderer.getInstance(context).spec }
  val palette = rememberHomePalette()
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val coroutineScope = rememberCoroutineScope()
  val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val lookLabels = remember(isKorean) { CommodoreLookLabels(isKorean) }

  var selectedKind by remember(initialKind) { mutableStateOf(initialKind) }
  var commodoreAlias by remember { mutableStateOf("") }
  var selectedBase by remember { mutableStateOf((1..spec.plainCount).random()) }
  var selectedTone by remember { mutableStateOf<String?>(null) }
  var previewState by remember { mutableStateOf("idle") }
  var createdCommodoreId by remember { mutableStateOf<String?>(null) }
  var taskForceName by remember { mutableStateOf("") }
  var taskForceTopic by remember { mutableStateOf("") }
  var selectedMemberIds by remember(initialMemberIds) { mutableStateOf(initialMemberIds.distinct()) }
  var isSubmitting by remember { mutableStateOf(false) }
  var errorMessage by remember { mutableStateOf<String?>(null) }

  val promotedBase = selectedBase > spec.plainCount
  val previewCommodoreId = "__create_preview__"
  val previewKey = MongleSpec.commodoreAvatarKey(previewCommodoreId)
  val aliasCodePoints = commodoreAlias.codePointCount(0, commodoreAlias.length)

  val canSubmit = !isSubmitting && session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL &&
    when (selectedKind) {
      HomeCreateKind.COMMODORE -> commodoreAlias.trim().isNotEmpty()
      HomeCreateKind.TASK_FORCE -> {
        val name = taskForceName.trim()
        val topic = taskForceTopic.trim()
        name.isNotEmpty() &&
          name.length <= HomeCreationApi.MAX_TASKFORCE_NAME_LENGTH &&
          topic.isNotEmpty() &&
          topic.length <= HomeCreationApi.MAX_TASKFORCE_TOPIC_LENGTH &&
          selectedMemberIds.size in HomeCreationApi.MIN_TASKFORCE_MEMBERS..HomeCreationApi.MAX_TASKFORCE_MEMBERS
      }
    }

  val submitAction: () -> Unit = {
    if (canSubmit) {
      errorMessage = null
      isSubmitting = true
      val kind = selectedKind
      val alias = clampCommodoreAlias(commodoreAlias)
      val baseToSave = selectedBase
      val toneToSave = if (promotedBase) null else selectedTone
      val name = taskForceName
      val topic = taskForceTopic
      val members = selectedMemberIds
      coroutineScope.launch {
        try {
          when (kind) {
            HomeCreateKind.COMMODORE -> {
              val createdId = createdCommodoreId ?: HomeCreationApi.createCommodore(session, alias, ko = isKorean)
              createdCommodoreId = createdId
              session.setCommodoreLook(createdId, baseToSave, toneToSave)
              onCreatedCommodore(createdId)
            }
            HomeCreateKind.TASK_FORCE -> {
              val createdId = HomeCreationApi.createTaskForce(session, name, topic, members, ko = isKorean)
              onCreatedTaskForce(createdId)
            }
          }
        } catch (e: CancellationException) {
          throw e
        } catch (e: Exception) {
          errorMessage = e.message ?: if (isKorean) "사령관을 만들지 못했어요. 다시 시도해 주세요." else "Could not create the commodore. Try again."
        } finally {
          isSubmitting = false
        }
      }
    }
  }

  ModalBottomSheet(
    onDismissRequest = { if (!isSubmitting) onDismiss() },
    sheetState = sheetState,
    containerColor = palette.canvas,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .imePadding()
        .navigationBarsPadding(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = if (isKorean) "새로 만들기" else "New",
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
          color = palette.primaryText,
          modifier = Modifier.weight(1f),
        )
        TextButton(
          onClick = { if (!isSubmitting) onDismiss() },
          enabled = !isSubmitting,
        ) {
          Text(if (isKorean) "취소" else "Cancel")
        }
      }

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .verticalScroll(rememberScrollState())
          .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
      ) {

      // Segmented mode toggle (Commodore / TaskForce)
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(14.dp))
          .background(palette.subtleSurface)
          .padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        listOf(
          HomeCreateKind.COMMODORE to (if (isKorean) "사령관" else "Commodore"),
          HomeCreateKind.TASK_FORCE to (if (isKorean) "태스크포스" else "TaskForce"),
        ).forEach { (kind, label) ->
          val active = selectedKind == kind
          Surface(
            onClick = {
              if (!isSubmitting) {
                selectedKind = kind
                errorMessage = null
              }
            },
            modifier = Modifier
              .weight(1f)
              .heightIn(min = 40.dp),
            shape = RoundedCornerShape(10.dp),
            color = if (active) palette.floatingSurface else androidx.compose.ui.graphics.Color.Transparent,
            border = if (active) BorderStroke(1.dp, palette.hairline) else null,
          ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 8.dp)) {
              Text(
                text = label,
                style = MaterialTheme.typography.labelLarge.copy(
                  fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                ),
                color = if (active) palette.primaryText else palette.secondaryText,
              )
            }
          }
        }
      }

      if (!errorMessage.isNullOrBlank()) {
        Surface(
          modifier = Modifier.fillMaxWidth(),
          shape = RoundedCornerShape(12.dp),
          color = palette.subtleSurface,
          border = BorderStroke(1.dp, palette.hairline),
        ) {
          Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Icon(
              imageVector = Icons.Outlined.ErrorOutline,
              contentDescription = null,
              tint = palette.statusError,
              modifier = Modifier.size(18.dp),
            )
            Text(
              text = errorMessage.orEmpty(),
              style = MaterialTheme.typography.bodySmall,
              color = palette.primaryText,
            )
          }
        }
      }

      when (selectedKind) {
        HomeCreateKind.COMMODORE -> {
          val previewStates = listOf("running", "awaiting", "unseen", "idle", "ended")
          val promotedIds = spec.presets.map { it.id }.filter { it > spec.plainCount }
          val shownTone = if (promotedBase) spec.preset(selectedBase).tone else selectedTone ?: spec.preset(selectedBase).tone

          Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            // A1: Live Monggle preview + 5 preview state toggles
            Box(
              modifier = Modifier
                .size(84.dp)
                .semantics { contentDescription = lookLabels.base(selectedBase) },
              contentAlignment = Alignment.Center,
            ) {
              MongleAvatarView(
                commodoreId = previewCommodoreId,
                avatarLooks = mapOf(previewKey to AvatarLook(selectedBase, if (promotedBase) null else selectedTone)),
                runPhase = null,
                runStep = null,
                fallbackInitial = commodoreAlias.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
                size = 84.dp,
                previewState = previewState,
              )
            }

            Row(
              modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .selectableGroup(),
              horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              previewStates.forEach { stateKey ->
                val isSelected = stateKey == previewState
                Box(
                  modifier = Modifier
                    .heightIn(min = 32.dp)
                    .background(if (isSelected) palette.selectedRowBg else Color.Transparent, CircleShape)
                    .selectable(selected = isSelected, role = Role.RadioButton) { previewState = stateKey }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    text = lookLabels.state(stateKey),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (isSelected) palette.primaryText else palette.mutedText,
                    maxLines = 1,
                  )
                }
              }
            }

            OutlinedTextField(
              value = commodoreAlias,
              onValueChange = { next ->
                commodoreAlias = clampCommodoreAlias(next)
                errorMessage = null
              },
              label = { Text(if (isKorean) "이름" else "Name") },
              placeholder = { Text(if (isKorean) "사령관 이름 입력" else "Commodore name") },
              supportingText = {
                val limitText = if (aliasCodePoints >= COMMODORE_ALIAS_MAX_LENGTH) {
                  if (isKorean) "사령관 이름은 최대 ${COMMODORE_ALIAS_MAX_LENGTH}자까지 쓸 수 있어요."
                  else "Names can be up to $COMMODORE_ALIAS_MAX_LENGTH characters."
                } else {
                  "$aliasCodePoints/$COMMODORE_ALIAS_MAX_LENGTH"
                }
                Text(limitText)
              },
              singleLine = true,
              enabled = !isSubmitting,
              keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
              keyboardActions = KeyboardActions(onDone = { submitAction() }),
              modifier = Modifier.fillMaxWidth(),
            )

            // Shape selector: Promoted (3) above Plain (15)
            Row(
              modifier = Modifier.fillMaxWidth(),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = lookLabels.shape,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = palette.primaryText,
                modifier = Modifier.weight(1f),
              )
              TextButton(
                onClick = {
                  selectedBase = (1..spec.plainCount).filter { it != selectedBase }.random()
                },
                enabled = !isSubmitting,
              ) {
                Text(lookLabels.reroll)
              }
            }

            if (promotedIds.isNotEmpty()) {
              Text(
                text = lookLabels.promotedGroup,
                style = MaterialTheme.typography.labelMedium,
                color = palette.secondaryText,
                modifier = Modifier.fillMaxWidth(),
              )
              CreateLookBaseRow(
                ids = promotedIds,
                selectedBase = selectedBase,
                tone = null,
                previewCommodoreId = previewCommodoreId,
                previewKey = previewKey,
                labels = lookLabels,
                enabled = !isSubmitting,
                palette = palette,
                onSelect = { next ->
                  selectedBase = next
                  selectedTone = null
                },
              )
            }

            Text(
              text = lookLabels.baseGroup,
              style = MaterialTheme.typography.labelMedium,
              color = palette.secondaryText,
              modifier = Modifier.fillMaxWidth(),
            )
            (1..spec.plainCount).chunked(5).forEach { rowIds ->
              CreateLookBaseRow(
                ids = rowIds,
                selectedBase = selectedBase,
                tone = if (promotedBase) null else selectedTone,
                previewCommodoreId = previewCommodoreId,
                previewKey = previewKey,
                labels = lookLabels,
                enabled = !isSubmitting,
                palette = palette,
                onSelect = { next -> selectedBase = next },
              )
            }

            // 8 tone dots
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .selectableGroup()
                .semantics { contentDescription = lookLabels.toneGroup },
              horizontalArrangement = Arrangement.SpaceBetween,
            ) {
              COMMODORE_LOOK_TONES.forEach { toneKey ->
                val rgb = spec.vivid[toneKey]
                val swatchColor = if (rgb != null && rgb.size >= 3) Color(rgb[0], rgb[1], rgb[2]) else palette.mutedText
                val isSelected = toneKey == shownTone
                Box(
                  modifier = Modifier
                    .size(34.dp)
                    .alpha(if (promotedBase) 0.35f else 1f)
                    .selectable(
                      selected = isSelected,
                      enabled = !promotedBase && !isSubmitting,
                      role = Role.RadioButton,
                    ) { selectedTone = toneKey }
                    .semantics { contentDescription = lookLabels.tone(toneKey) },
                  contentAlignment = Alignment.Center,
                ) {
                  Box(
                    modifier = Modifier
                      .size(24.dp)
                      .then(if (isSelected) Modifier.border(2.dp, palette.primaryText, CircleShape) else Modifier)
                      .padding(if (isSelected) 3.dp else 0.dp)
                      .background(swatchColor, CircleShape),
                  )
                }
              }
            }
            if (promotedBase) {
              Text(
                text = lookLabels.toneLocked,
                style = MaterialTheme.typography.labelSmall,
                color = palette.mutedText,
                modifier = Modifier.fillMaxWidth(),
              )
            }
            Text(
              text = if (isKorean) {
                "만든 뒤에 작전 구역을 바로 연결할 수 있어요."
              } else {
                "You can link a Theater right after creating this Commodore."
              },
              style = MaterialTheme.typography.bodySmall,
              color = palette.mutedText,
              modifier = Modifier.fillMaxWidth(),
            )
          }
        }

        HomeCreateKind.TASK_FORCE -> {
          Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(
              value = taskForceName,
              onValueChange = {
                if (it.length <= HomeCreationApi.MAX_TASKFORCE_NAME_LENGTH) {
                  taskForceName = it
                  errorMessage = null
                }
              },
              label = { Text(if (isKorean) "태스크포스 이름" else "TaskForce name") },
              supportingText = {
                Text("${taskForceName.trim().length}/${HomeCreationApi.MAX_TASKFORCE_NAME_LENGTH}")
              },
              singleLine = true,
              enabled = !isSubmitting,
              modifier = Modifier.fillMaxWidth(),
            )

            OutlinedTextField(
              value = taskForceTopic,
              onValueChange = {
                if (it.length <= HomeCreationApi.MAX_TASKFORCE_TOPIC_LENGTH) {
                  taskForceTopic = it
                  errorMessage = null
                }
              },
              label = { Text(if (isKorean) "주제" else "Topic") },
              placeholder = {
                Text(if (isKorean) "함께 논의할 주제를 입력하세요" else "What should this TaskForce discuss?")
              },
              minLines = 3,
              maxLines = 5,
              enabled = !isSubmitting,
              modifier = Modifier.fillMaxWidth(),
            )

            Row(
              modifier = Modifier.fillMaxWidth(),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = if (isKorean) "참여 사령관" else "Participating Commodores",
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                color = palette.secondaryText,
                modifier = Modifier.weight(1f),
              )
              Text(
                text = if (isKorean) {
                  "${selectedMemberIds.size}명 선택 (최소 2명)"
                } else {
                  "${selectedMemberIds.size} selected (min 2)"
                },
                style = MaterialTheme.typography.labelSmall,
                color = palette.mutedText,
              )
            }

            if (commodores.size < HomeCreationApi.MIN_TASKFORCE_MEMBERS) {
              Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = palette.subtleSurface,
              ) {
                Text(
                  text = if (isKorean) {
                    "태스크포스를 만들려면 사령관이 2명 이상 필요합니다."
                  } else {
                    "At least 2 Commodores are required to create a TaskForce."
                  },
                  style = MaterialTheme.typography.bodySmall,
                  color = palette.mutedText,
                  modifier = Modifier.padding(12.dp),
                )
              }
            } else {
              Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                commodores.forEach { commodore ->
                  val isSelected = commodore.id in selectedMemberIds
                  Surface(
                    onClick = {
                      if (!isSubmitting) {
                        selectedMemberIds = if (isSelected) {
                          selectedMemberIds.filterNot { it == commodore.id }
                        } else if (selectedMemberIds.size < HomeCreationApi.MAX_TASKFORCE_MEMBERS) {
                          selectedMemberIds + commodore.id
                        } else {
                          selectedMemberIds
                        }
                        errorMessage = null
                      }
                    },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    color = if (isSelected) palette.selectedRowBg else palette.subtleSurface,
                    border = BorderStroke(1.dp, if (isSelected) palette.hairlineStrong else palette.hairline),
                  ) {
                    Row(
                      modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                      verticalAlignment = Alignment.CenterVertically,
                    ) {
                      Box(Modifier.size(30.dp), contentAlignment = Alignment.Center) {
                        commodoreAvatar(commodore)
                      }
                      Spacer(modifier = Modifier.width(12.dp))
                      Text(
                        text = commodore.name,
                        style = MaterialTheme.typography.bodyMedium.copy(
                          fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                        ),
                        color = palette.primaryText,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                      )
                      Icon(
                        imageVector = if (isSelected) Icons.Rounded.CheckCircle else Icons.Outlined.Circle,
                        contentDescription = null,
                        tint = if (isSelected) MaterialTheme.colorScheme.primary else palette.mutedText,
                        modifier = Modifier.size(20.dp),
                      )
                    }
                  }
                }
              }
            }
          }
        }
      }

      }

      Box(
        modifier = Modifier
          .fillMaxWidth()
          .height(0.5.dp)
          .background(palette.hairline),
      )
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 12.dp),
      ) {
        Button(
          onClick = submitAction,
          enabled = canSubmit,
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp),
          shape = RoundedCornerShape(14.dp),
        ) {
          if (isSubmitting) {
            CircularProgressIndicator(
              modifier = Modifier.size(18.dp),
              strokeWidth = 2.dp,
              color = MaterialTheme.colorScheme.onPrimary,
            )
          } else {
            Text(if (isKorean) "만들기" else "Create")
          }
        }
      }
    }
  }
}

@Composable
private fun CreateLookBaseRow(
  ids: List<Int>,
  selectedBase: Int,
  tone: String?,
  previewCommodoreId: String,
  previewKey: String,
  labels: CommodoreLookLabels,
  enabled: Boolean,
  palette: HomePalette,
  onSelect: (Int) -> Unit,
) {
  Row(
    modifier = Modifier.fillMaxWidth().selectableGroup(),
    horizontalArrangement = Arrangement.SpaceEvenly,
  ) {
    ids.forEach { id ->
      val isSelected = id == selectedBase
      Box(
        modifier = Modifier
          .size(48.dp)
          .then(if (isSelected) Modifier.border(2.dp, palette.primaryText, CircleShape) else Modifier)
          .selectable(selected = isSelected, enabled = enabled, role = Role.RadioButton) { onSelect(id) }
          .semantics { contentDescription = labels.base(id) },
        contentAlignment = Alignment.Center,
      ) {
        MongleAvatarView(
          commodoreId = previewCommodoreId,
          avatarLooks = mapOf(previewKey to AvatarLook(id, tone)),
          runPhase = null,
          runStep = null,
          fallbackInitial = labels.base(id).take(1),
          size = 36.dp,
        )
      }
    }
  }
}
