package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowDownward
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarLayout
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarSection
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.profile.CommodoreDeleteDialog
import com.dotobokuri.fleet.nativeapp.profile.CommodoreProfileScreen
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject

internal const val MAX_SIDEBAR_SECTION_NAME_LENGTH = 80

@Immutable
internal data class SidebarBucket(
  /** Null when unsectioned (either flat single bucket when no sections exist, or trailing "No section"). */
  val section: CommodoreSidebarSection?,
  /** True when the layout has at least one section so a header should be rendered. */
  val showHeader: Boolean,
  val collapsed: Boolean,
  val items: List<CommodoreItem>,
)

internal object HomeSidebarLayoutLogic {
  /**
   * Mirrors console's `commodoreSidebarBuckets`:
   * - When `layout.sections` is empty, returns a single unsectioned bucket with `showHeader = false`.
   * - Otherwise returns one bucket per section followed by a trailing unsectioned bucket (`No section`).
   */
  fun buildBuckets(
    layout: CommodoreSidebarLayout,
    commodores: List<CommodoreItem>,
  ): List<SidebarBucket> {
    if (layout.sections.isEmpty()) {
      return listOf(
        SidebarBucket(
          section = null,
          showHeader = false,
          collapsed = false,
          items = commodores,
        ),
      )
    }
    val buckets = ArrayList<SidebarBucket>(layout.sections.size + 1)
    for (section in layout.sections) {
      buckets.add(
        SidebarBucket(
          section = section,
          showHeader = true,
          collapsed = section.collapsed,
          items = commodores.filter { layout.membership[it.id] == section.id },
        ),
      )
    }
    val validSectionIds = layout.sections.map { it.id }.toSet()
    val unsectioned = commodores.filter { layout.membership[it.id] !in validSectionIds }
    buckets.add(
      SidebarBucket(
        section = null,
        showHeader = true,
        collapsed = layout.unsectionedCollapsed,
        items = unsectioned,
      ),
    )
    return buckets
  }

  /**
   * Moves [commodoreId] one step up or down within its visible bucket (preserving order of other buckets).
   * Returns the new full commodore order list, or null if already at the boundary.
   */
  fun reorderCommodoreInBucket(
    commodores: List<CommodoreItem>,
    layout: CommodoreSidebarLayout,
    commodoreId: String,
    moveUp: Boolean,
  ): List<CommodoreItem>? {
    val validSections = layout.sections.map { it.id }.toSet()
    val targetSection = layout.membership[commodoreId]?.takeIf { it in validSections }
    val bucketIndices = commodores.indices.filter { idx ->
      val sec = layout.membership[commodores[idx].id]?.takeIf { it in validSections }
      sec == targetSection
    }
    val pos = bucketIndices.indexOfFirst { commodores[it].id == commodoreId }
    if (pos < 0) return null
    val swapPos = if (moveUp) pos - 1 else pos + 1
    if (swapPos !in bucketIndices.indices) return null
    val mutable = commodores.toMutableList()
    val idxA = bucketIndices[pos]
    val idxB = bucketIndices[swapPos]
    val tmp = mutable[idxA]
    mutable[idxA] = mutable[idxB]
    mutable[idxB] = tmp
    return mutable
  }

  fun canMoveCommodore(
    commodores: List<CommodoreItem>,
    layout: CommodoreSidebarLayout,
    commodoreId: String,
    moveUp: Boolean,
  ): Boolean = reorderCommodoreInBucket(commodores, layout, commodoreId, moveUp) != null

  fun optimisticCollapse(
    layout: CommodoreSidebarLayout,
    sectionId: String?,
    collapsed: Boolean,
  ): CommodoreSidebarLayout = if (sectionId == null) {
    layout.copy(unsectionedCollapsed = collapsed)
  } else {
    layout.copy(
      sections = layout.sections.map { sec ->
        if (sec.id == sectionId) sec.copy(collapsed = collapsed) else sec
      },
    )
  }

  fun optimisticMoveToSection(
    layout: CommodoreSidebarLayout,
    rowId: String,
    sectionId: String?,
  ): CommodoreSidebarLayout {
    val nextMembership = LinkedHashMap(layout.membership)
    if (sectionId == null) {
      nextMembership.remove(rowId)
    } else {
      nextMembership[rowId] = sectionId
    }
    return layout.copy(membership = nextMembership)
  }

  fun optimisticRenameSection(
    layout: CommodoreSidebarLayout,
    sectionId: String,
    newName: String,
  ): CommodoreSidebarLayout {
    val trimmed = newName.trim().take(MAX_SIDEBAR_SECTION_NAME_LENGTH)
    if (trimmed.isEmpty()) return layout
    return layout.copy(
      sections = layout.sections.map { sec ->
        if (sec.id == sectionId) sec.copy(name = trimmed) else sec
      },
    )
  }

  fun optimisticReorderSection(
    layout: CommodoreSidebarLayout,
    sectionId: String,
    direction: String,
  ): CommodoreSidebarLayout? {
    val idx = layout.sections.indexOfFirst { it.id == sectionId }
    if (idx < 0) return null
    val swapIdx = if (direction == "up") idx - 1 else idx + 1
    if (swapIdx !in layout.sections.indices) return null
    val mutable = layout.sections.toMutableList()
    val tmp = mutable[idx]
    mutable[idx] = mutable[swapIdx]
    mutable[swapIdx] = tmp
    return layout.copy(sections = mutable)
  }

  fun optimisticDeleteSection(
    layout: CommodoreSidebarLayout,
    sectionId: String,
  ): CommodoreSidebarLayout {
    val remaining = layout.sections.filterNot { it.id == sectionId }
    val nextMembership = layout.membership.filterValues { it != sectionId }
    return layout.copy(
      sections = remaining,
      membership = nextMembership,
    )
  }
}

internal data class HomeSidebarMutationSnapshot(
  val commodores: List<CommodoreItem>,
  val order: List<String>,
  val sidebarLayout: CommodoreSidebarLayout,
)

internal sealed interface HomeSidebarMutationResult {
  data class Success(val snapshot: HomeSidebarMutationSnapshot) : HomeSidebarMutationResult
  data class Failure(val rollback: HomeSidebarMutationSnapshot, val isOrderError: Boolean) : HomeSidebarMutationResult
}

internal object HomeSidebarApi {
  fun commandCreate(name: String, rowId: String? = null, afterId: String? = null): JSONObject =
    JSONObject().apply {
      put("op", "create")
      put("name", name.trim().take(MAX_SIDEBAR_SECTION_NAME_LENGTH))
      if (!rowId.isNullOrBlank()) put("rowId", rowId)
      if (!afterId.isNullOrBlank()) put("afterId", afterId)
    }

  fun commandRename(sectionId: String, name: String): JSONObject =
    JSONObject()
      .put("op", "rename")
      .put("sectionId", sectionId)
      .put("name", name.trim().take(MAX_SIDEBAR_SECTION_NAME_LENGTH))

  fun commandReorder(sectionId: String, direction: String): JSONObject =
    JSONObject()
      .put("op", "reorder")
      .put("sectionId", sectionId)
      .put("direction", direction)

  fun commandCollapse(sectionId: String?, collapsed: Boolean): JSONObject =
    JSONObject()
      .put("op", "collapse")
      .put("sectionId", sectionId ?: JSONObject.NULL)
      .put("collapsed", collapsed)

  fun commandDelete(sectionId: String): JSONObject =
    JSONObject()
      .put("op", "delete")
      .put("sectionId", sectionId)
      .put("confirm", true)

  fun commandMove(rowId: String, sectionId: String?): JSONObject =
    JSONObject()
      .put("op", "move")
      .put("rowId", rowId)
      .put("sectionId", sectionId ?: JSONObject.NULL)

  /**
   * Executes an optimistic order mutation against `POST /api/v1/commodore/order`.
   * Applies [optimistic] immediately, then returns authoritative server state or rolls back immediately on failure.
   */
  suspend fun runOrderMutation(
    previous: HomeSidebarMutationSnapshot,
    optimistic: HomeSidebarMutationSnapshot,
    applyState: (HomeSidebarMutationSnapshot) -> Unit,
    postOrder: suspend (List<String>) -> HomeSidebarMutationSnapshot,
  ): HomeSidebarMutationResult {
    applyState(optimistic)
    return try {
      val server = postOrder(optimistic.order)
      applyState(server)
      HomeSidebarMutationResult.Success(server)
    } catch (e: CancellationException) {
      applyState(previous)
      throw e
    } catch (_: Throwable) {
      applyState(previous)
      HomeSidebarMutationResult.Failure(rollback = previous, isOrderError = true)
    }
  }

  /**
   * Executes an optimistic sidebar section mutation against `POST /api/v1/commodore/sidebar`.
   * Applies [optimistic] immediately, then returns authoritative server state or rolls back immediately on failure.
   */
  suspend fun runSidebarMutation(
    previous: HomeSidebarMutationSnapshot,
    optimistic: HomeSidebarMutationSnapshot,
    applyState: (HomeSidebarMutationSnapshot) -> Unit,
    postSidebar: suspend () -> HomeSidebarMutationSnapshot,
  ): HomeSidebarMutationResult {
    applyState(optimistic)
    return try {
      val server = postSidebar()
      applyState(server)
      HomeSidebarMutationResult.Success(server)
    } catch (e: CancellationException) {
      applyState(previous)
      throw e
    } catch (_: Throwable) {
      applyState(previous)
      HomeSidebarMutationResult.Failure(rollback = previous, isOrderError = false)
    }
  }

  suspend fun postOrder(
    session: ConsoleSessionHandle,
    commodoreIds: List<String>,
    fallbackLayout: CommodoreSidebarLayout,
  ): HomeSidebarMutationSnapshot {
    if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) {
      throw IllegalStateException("read_only")
    }
    val arr = JSONArray().apply { commodoreIds.forEach(::put) }
    val body = JSONObject().put("commodoreIds", arr).toString().toByteArray(Charsets.UTF_8)
    val response = session.post(ConsoleRoute.COMMODORE_ORDER, body)
    if (response.status !in 200..299) {
      throw IllegalStateException("http_${response.status}")
    }
    val parsed = FleetRemoteClient.parseCommodoreListSnapshot(response.body.toString(Charsets.UTF_8))
    return HomeSidebarMutationSnapshot(
      commodores = parsed.commodores,
      order = parsed.order.ifEmpty { parsed.commodores.map { it.id } },
      sidebarLayout = fallbackLayout,
    )
  }

  suspend fun postSidebarCommand(
    session: ConsoleSessionHandle,
    command: JSONObject,
  ): HomeSidebarMutationSnapshot {
    if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) {
      throw IllegalStateException("read_only")
    }
    val body = command.toString().toByteArray(Charsets.UTF_8)
    val response = session.post(ConsoleRoute.COMMODORE_SIDEBAR, body)
    if (response.status !in 200..299) {
      throw IllegalStateException("http_${response.status}")
    }
    val parsed = FleetRemoteClient.parseCommodoreListSnapshot(response.body.toString(Charsets.UTF_8))
    return HomeSidebarMutationSnapshot(
      commodores = parsed.commodores,
      order = parsed.order.ifEmpty { parsed.commodores.map { it.id } },
      sidebarLayout = parsed.sidebarLayout,
    )
  }
}

internal class HomeSidebarLabels(val isKorean: Boolean) {
  // Exact labels matching runtime/fleet-screen/core/client/src/i18n/messages/workspace.ts
  val noSection: String get() = if (isKorean) "섹션 없음" else "No section"
  val defaultSectionName: String get() = if (isKorean) "새 섹션" else "New section"
  val createSection: String get() = if (isKorean) "새 섹션 만들기" else "Create new section"
  val moveToSection: String get() = if (isKorean) "섹션으로 이동" else "Move to section"
  val renameSection: String get() = if (isKorean) "이름 바꾸기" else "Rename"
  val moveUp: String get() = if (isKorean) "위로 이동" else "Move up"
  val moveDown: String get() = if (isKorean) "아래로 이동" else "Move down"
  val deleteSection: String get() = if (isKorean) "섹션 삭제" else "Delete section"
  fun deleteSectionQuestion(name: String): String =
    if (isKorean) "'$name' 섹션을 삭제하고 안의 사령관을 '섹션 없음'으로 옮길까요?"
    else "Delete the “$name” section, moving its commodores to “No section”?"
  val sectionSaveError: String get() =
    if (isKorean) "섹션 변경을 저장하지 못했어요. 다시 시도해 주세요."
    else "Could not save the section change. Try again."
  val orderSaveError: String get() =
    if (isKorean) "섹션 순서를 저장하지 못했어요."
    else "Could not save the section order."
  val commodoreSettings: String get() = if (isKorean) "사령관 설정" else "Commodore settings"
  val createTaskForce: String get() = if (isKorean) "태스크포스 만들기" else "Create TaskForce"
  val addTheater: String get() = if (isKorean) "작전 구역 추가" else "Add Theater"
  val deleteCommodore: String get() = if (isKorean) "사령관 삭제" else "Delete commodore"
  val sectionNamePlaceholder: String get() = if (isKorean) "섹션 이름" else "Section name"
  val save: String get() = if (isKorean) "저장" else "Save"
  val create: String get() = if (isKorean) "만들기" else "Create"
  val cancel: String get() = if (isKorean) "취소" else "Cancel"
  val sectionEmpty: String get() = if (isKorean) "비어 있음" else "Empty"
  fun sectionActionsAria(name: String): String =
    if (isKorean) "$name 섹션 동작" else "$name section actions"
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SidebarSectionHeaderRow(
  section: CommodoreSidebarSection?,
  itemCount: Int,
  collapsed: Boolean,
  compact: Boolean,
  canManage: Boolean,
  labels: HomeSidebarLabels,
  onToggleCollapse: () -> Unit,
  onManageSection: ((CommodoreSidebarSection) -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val title = section?.name ?: labels.noSection
  val horizontalPad = if (compact) 14.dp else 20.dp

  Row(
    modifier = modifier
      .fillMaxWidth()
      .heightIn(min = 38.dp)
      .combinedClickable(
        role = Role.Button,
        onClick = onToggleCollapse,
        onLongClick = if (canManage && section != null && onManageSection != null) {
          { onManageSection(section) }
        } else null,
      )
      .padding(start = horizontalPad, end = if (canManage && section != null) 8.dp else horizontalPad, top = 6.dp, bottom = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Icon(
      imageVector = if (collapsed) Icons.Rounded.ChevronRight else Icons.Rounded.KeyboardArrowDown,
      contentDescription = null,
      tint = palette.mutedText,
      modifier = Modifier.size(18.dp),
    )
    Spacer(Modifier.width(4.dp))
    Text(
      text = title,
      style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
      color = palette.secondaryText,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f).semantics { heading() },
    )
    Text(
      text = itemCount.toString(),
      style = MaterialTheme.typography.labelSmall,
      color = palette.mutedText,
    )
    if (canManage && section != null && onManageSection != null) {
      IconButton(
        onClick = { onManageSection(section) },
        modifier = Modifier
          .size(34.dp)
          .semantics { contentDescription = labels.sectionActionsAria(section.name) },
      ) {
        Icon(
          imageVector = Icons.Outlined.MoreVert,
          contentDescription = null,
          tint = palette.mutedText,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CommodoreContextMenuSheet(
  commodore: CommodoreItem,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  canMoveUp: Boolean,
  canMoveDown: Boolean,
  labels: HomeSidebarLabels,
  onMoveToSection: () -> Unit,
  onMoveUp: () -> Unit,
  onMoveDown: () -> Unit,
  onOpenSettings: () -> Unit,
  onCreateTaskForce: () -> Unit,
  onAddTheater: () -> Unit,
  onDeleteCommodore: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = rememberHomePalette()
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = palette.canvas,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding()
        .padding(bottom = 16.dp),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Box(Modifier.size(36.dp), contentAlignment = Alignment.Center) {
          commodoreAvatar(commodore)
        }
        Text(
          text = commodore.name,
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
      }
      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

      ContextMenuRow(
        icon = Icons.AutoMirrored.Outlined.DriveFileMove,
        label = labels.moveToSection,
        onClick = { onDismiss(); onMoveToSection() },
      )
      if (canMoveUp) {
        ContextMenuRow(
          icon = Icons.Outlined.ArrowUpward,
          label = labels.moveUp,
          onClick = { onDismiss(); onMoveUp() },
        )
      }
      if (canMoveDown) {
        ContextMenuRow(
          icon = Icons.Outlined.ArrowDownward,
          label = labels.moveDown,
          onClick = { onDismiss(); onMoveDown() },
        )
      }
      HorizontalDivider(Modifier.padding(vertical = 4.dp), thickness = 0.5.dp, color = palette.hairline)
      ContextMenuRow(
        icon = Icons.Outlined.Settings,
        label = labels.commodoreSettings,
        onClick = { onDismiss(); onOpenSettings() },
      )
      ContextMenuRow(
        icon = Icons.Outlined.Groups,
        label = labels.createTaskForce,
        onClick = { onDismiss(); onCreateTaskForce() },
      )
      ContextMenuRow(
        icon = Icons.Outlined.FolderOpen,
        label = labels.addTheater,
        onClick = { onDismiss(); onAddTheater() },
      )
      HorizontalDivider(Modifier.padding(vertical = 4.dp), thickness = 0.5.dp, color = palette.hairline)
      ContextMenuRow(
        icon = Icons.Outlined.Delete,
        label = labels.deleteCommodore,
        destructive = true,
        onClick = { onDismiss(); onDeleteCommodore() },
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MoveToSectionSheet(
  commodoreName: String,
  layout: CommodoreSidebarLayout,
  currentSectionId: String?,
  labels: HomeSidebarLabels,
  onPickSection: (String?) -> Unit,
  onCreateNewSection: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = rememberHomePalette()
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = palette.canvas,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .navigationBarsPadding()
        .padding(bottom = 16.dp),
    ) {
      Column(modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) {
        Text(
          text = labels.moveToSection,
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
        )
        Text(
          text = commodoreName,
          style = MaterialTheme.typography.bodySmall,
          color = palette.mutedText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

      SectionChoiceRow(
        label = labels.noSection,
        selected = currentSectionId == null,
        onClick = { onDismiss(); onPickSection(null) },
      )
      layout.sections.forEach { section ->
        SectionChoiceRow(
          label = section.name,
          selected = currentSectionId == section.id,
          onClick = { onDismiss(); onPickSection(section.id) },
        )
      }
      HorizontalDivider(Modifier.padding(vertical = 4.dp), thickness = 0.5.dp, color = palette.hairline)
      ContextMenuRow(
        icon = Icons.Outlined.Add,
        label = labels.createSection,
        onClick = { onDismiss(); onCreateNewSection() },
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SectionActionsSheet(
  section: CommodoreSidebarSection,
  canMoveUp: Boolean,
  canMoveDown: Boolean,
  labels: HomeSidebarLabels,
  onRename: () -> Unit,
  onMoveUp: () -> Unit,
  onMoveDown: () -> Unit,
  onDelete: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = rememberHomePalette()
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = palette.canvas,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding()
        .padding(bottom = 16.dp),
    ) {
      Text(
        text = section.name,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        color = palette.primaryText,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
      )
      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
      ContextMenuRow(
        icon = Icons.Outlined.Edit,
        label = labels.renameSection,
        onClick = { onDismiss(); onRename() },
      )
      if (canMoveUp) {
        ContextMenuRow(
          icon = Icons.Outlined.ArrowUpward,
          label = labels.moveUp,
          onClick = { onDismiss(); onMoveUp() },
        )
      }
      if (canMoveDown) {
        ContextMenuRow(
          icon = Icons.Outlined.ArrowDownward,
          label = labels.moveDown,
          onClick = { onDismiss(); onMoveDown() },
        )
      }
      HorizontalDivider(Modifier.padding(vertical = 4.dp), thickness = 0.5.dp, color = palette.hairline)
      ContextMenuRow(
        icon = Icons.Outlined.Delete,
        label = labels.deleteSection,
        destructive = true,
        onClick = { onDismiss(); onDelete() },
      )
    }
  }
}

@Composable
internal fun SectionNameDialog(
  title: String,
  initialName: String,
  confirmLabel: String,
  labels: HomeSidebarLabels,
  onConfirm: (String) -> Unit,
  onDismiss: () -> Unit,
) {
  var name by remember(initialName) { mutableStateOf(initialName) }
  val trimmed = name.trim()

  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(title) },
    text = {
      OutlinedTextField(
        value = name,
        onValueChange = { next ->
          if (next.length <= MAX_SIDEBAR_SECTION_NAME_LENGTH) name = next
        },
        singleLine = true,
        placeholder = { Text(labels.sectionNamePlaceholder) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(
          onDone = { if (trimmed.isNotEmpty()) onConfirm(trimmed) },
        ),
        modifier = Modifier.fillMaxWidth(),
      )
    },
    confirmButton = {
      Button(
        onClick = { if (trimmed.isNotEmpty()) onConfirm(trimmed) },
        enabled = trimmed.isNotEmpty(),
      ) {
        Text(confirmLabel)
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss) { Text(labels.cancel) }
    },
  )
}

@Composable
internal fun DeleteSectionConfirmDialog(
  section: CommodoreSidebarSection,
  labels: HomeSidebarLabels,
  onConfirm: () -> Unit,
  onDismiss: () -> Unit,
) {
  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(labels.deleteSection) },
    text = { Text(labels.deleteSectionQuestion(section.name)) },
    confirmButton = {
      Button(
        onClick = onConfirm,
        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
      ) {
        Text(labels.deleteSection)
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss) { Text(labels.cancel) }
    },
  )
}

@Composable
internal fun StandaloneCommodoreProfileDialog(
  session: ConsoleSessionHandle,
  commodoreId: String,
  title: String,
  avatarLooks: Map<String, AvatarLook>,
  focusTheaters: Boolean,
  openFolderBrowserOnStart: Boolean,
  isKorean: Boolean,
  onDismiss: () -> Unit,
) {
  val palette = rememberHomePalette()
  Dialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
  ) {
    Surface(
      modifier = Modifier.fillMaxSize(),
      color = palette.canvas,
    ) {
      Column(Modifier.fillMaxSize()) {
        Box(
          Modifier
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
            .padding(horizontal = 16.dp, vertical = 10.dp)
            .heightIn(min = 44.dp),
        ) {
          HomeFloatingBackButton(
            onClick = onDismiss,
            contentDescriptionText = if (isKorean) "닫기" else "Close",
            modifier = Modifier.align(Alignment.CenterStart),
          )
          Text(
            text = title,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
              .align(Alignment.Center)
              .padding(horizontal = 56.dp)
              .semantics { heading() },
          )
        }
        Box(
          Modifier
            .weight(1f)
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)),
        ) {
          CommodoreProfileScreen(
            session = session,
            commodoreId = commodoreId,
            avatarLooks = avatarLooks,
            showsDescription = false,
            focusTheaters = focusTheaters,
            openFolderBrowserOnStart = openFolderBrowserOnStart,
            onDeleted = onDismiss,
          )
        }
      }
    }
  }
}

@Stable
internal class HomeSidebarInteractionController(
  val canManage: Boolean,
  private val session: ConsoleSessionHandle,
  private val scope: CoroutineScope,
  private val readSnapshot: () -> HomeSidebarMutationSnapshot,
  private val applySnapshot: (HomeSidebarMutationSnapshot) -> Unit,
  private val onRefreshAfterChange: () -> Unit,
  private val onOpenCreateTaskForce: (memberId: String) -> Unit,
  private val isKorean: () -> Boolean,
) {
  var contextCommodore by mutableStateOf<CommodoreItem?>(null)
  var moveTargetCommodore by mutableStateOf<CommodoreItem?>(null)
  var createSectionForRowId by mutableStateOf<String?>(null)
  var showCreateSectionDialog by mutableStateOf(false)
  var activeSectionMenu by mutableStateOf<CommodoreSidebarSection?>(null)
  var renameSectionTarget by mutableStateOf<CommodoreSidebarSection?>(null)
  var deleteSectionTarget by mutableStateOf<CommodoreSidebarSection?>(null)
  var deleteCommodoreTarget by mutableStateOf<CommodoreItem?>(null)
  var profileTarget by mutableStateOf<Triple<CommodoreItem, Boolean, Boolean>?>(null) // (item, focusTheaters, openFolderBrowser)
  var sidebarError by mutableStateOf<String?>(null)
  private var busy = false

  fun clearAll() {
    contextCommodore = null
    moveTargetCommodore = null
    createSectionForRowId = null
    showCreateSectionDialog = false
    activeSectionMenu = null
    renameSectionTarget = null
    deleteSectionTarget = null
    deleteCommodoreTarget = null
    profileTarget = null
    sidebarError = null
  }

  fun openContextMenu(commodore: CommodoreItem) {
    if (!canManage) return
    contextCommodore = commodore
  }

  fun openSectionActions(section: CommodoreSidebarSection) {
    if (!canManage) return
    activeSectionMenu = section
  }

  fun openPostCreateTheaters(commodore: CommodoreItem) {
    if (!canManage) return
    profileTarget = Triple(commodore, true, false)
  }

  fun openCreateTaskForceFor(commodore: CommodoreItem) {
    if (!canManage) return
    onOpenCreateTaskForce(commodore.id)
  }

  fun toggleCollapse(sectionId: String?, collapsed: Boolean) {
    val prev = readSnapshot()
    val nextLayout = HomeSidebarLayoutLogic.optimisticCollapse(prev.sidebarLayout, sectionId, collapsed)
    if (!canManage) {
      // Read-only: allow local collapse toggle without server write? Wait: rule 7 says read-only hides/blocks mutations.
      // Only update UI collapse if full access, or local-only collapse without network call.
      return
    }
    runSidebarCommand(
      optimisticLayout = nextLayout,
      command = HomeSidebarApi.commandCollapse(sectionId, collapsed),
    )
  }

  fun moveCommodoreUpOrDown(commodoreId: String, moveUp: Boolean) {
    if (!canManage || busy) return
    val prev = readSnapshot()
    val nextCommodores = HomeSidebarLayoutLogic.reorderCommodoreInBucket(
      commodores = prev.commodores,
      layout = prev.sidebarLayout,
      commodoreId = commodoreId,
      moveUp = moveUp,
    ) ?: return
    val nextOrder = nextCommodores.map { it.id }
    val optimistic = prev.copy(commodores = nextCommodores, order = nextOrder)
    busy = true
    sidebarError = null
    scope.launch {
      try {
        val result = HomeSidebarApi.runOrderMutation(
          previous = prev,
          optimistic = optimistic,
          applyState = applySnapshot,
          postOrder = { ids -> HomeSidebarApi.postOrder(session, ids, prev.sidebarLayout) },
        )
        if (result is HomeSidebarMutationResult.Failure) {
          sidebarError = HomeSidebarLabels(isKorean()).orderSaveError
        }
      } finally {
        busy = false
      }
    }
  }

  fun moveCommodoreToSection(commodoreId: String, sectionId: String?) {
    if (!canManage) return
    val prev = readSnapshot()
    val nextLayout = HomeSidebarLayoutLogic.optimisticMoveToSection(prev.sidebarLayout, commodoreId, sectionId)
    runSidebarCommand(
      optimisticLayout = nextLayout,
      command = HomeSidebarApi.commandMove(commodoreId, sectionId),
    )
  }

  fun createSection(name: String, rowId: String?) {
    if (!canManage) return
    val prev = readSnapshot()
    runSidebarCommand(
      optimisticLayout = prev.sidebarLayout,
      command = HomeSidebarApi.commandCreate(name = name, rowId = rowId),
    )
  }

  fun renameSection(sectionId: String, name: String) {
    if (!canManage) return
    val prev = readSnapshot()
    val nextLayout = HomeSidebarLayoutLogic.optimisticRenameSection(prev.sidebarLayout, sectionId, name)
    runSidebarCommand(
      optimisticLayout = nextLayout,
      command = HomeSidebarApi.commandRename(sectionId, name),
    )
  }

  fun reorderSection(sectionId: String, direction: String) {
    if (!canManage) return
    val prev = readSnapshot()
    val nextLayout = HomeSidebarLayoutLogic.optimisticReorderSection(prev.sidebarLayout, sectionId, direction) ?: return
    runSidebarCommand(
      optimisticLayout = nextLayout,
      command = HomeSidebarApi.commandReorder(sectionId, direction),
    )
  }

  fun deleteSection(sectionId: String) {
    if (!canManage) return
    val prev = readSnapshot()
    val nextLayout = HomeSidebarLayoutLogic.optimisticDeleteSection(prev.sidebarLayout, sectionId)
    runSidebarCommand(
      optimisticLayout = nextLayout,
      command = HomeSidebarApi.commandDelete(sectionId),
    )
  }

  private fun runSidebarCommand(
    optimisticLayout: CommodoreSidebarLayout,
    command: JSONObject,
  ) {
    if (busy || !canManage) return
    val prev = readSnapshot()
    val optimistic = prev.copy(sidebarLayout = optimisticLayout)
    busy = true
    sidebarError = null
    scope.launch {
      try {
        val result = HomeSidebarApi.runSidebarMutation(
          previous = prev,
          optimistic = optimistic,
          applyState = applySnapshot,
          postSidebar = { HomeSidebarApi.postSidebarCommand(session, command) },
        )
        if (result is HomeSidebarMutationResult.Failure) {
          sidebarError = HomeSidebarLabels(isKorean()).sectionSaveError
        }
      } finally {
        busy = false
        onRefreshAfterChange()
      }
    }
  }
}

@Composable
internal fun HomeSidebarInteractionOverlays(
  controller: HomeSidebarInteractionController,
  session: ConsoleSessionHandle,
  commodores: List<CommodoreItem>,
  sidebarLayout: CommodoreSidebarLayout,
  avatarLooks: Map<String, AvatarLook>,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onAfterDelete: () -> Unit,
) {
  val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val labels = remember(isKorean) { HomeSidebarLabels(isKorean) }

  LaunchedEffect(session.sessionKey) {
    controller.clearAll()
  }

  val ctxTarget = controller.contextCommodore
  if (ctxTarget != null && controller.canManage) {
    CommodoreContextMenuSheet(
      commodore = ctxTarget,
      commodoreAvatar = commodoreAvatar,
      canMoveUp = HomeSidebarLayoutLogic.canMoveCommodore(commodores, sidebarLayout, ctxTarget.id, moveUp = true),
      canMoveDown = HomeSidebarLayoutLogic.canMoveCommodore(commodores, sidebarLayout, ctxTarget.id, moveUp = false),
      labels = labels,
      onMoveToSection = { controller.moveTargetCommodore = ctxTarget },
      onMoveUp = { controller.moveCommodoreUpOrDown(ctxTarget.id, moveUp = true) },
      onMoveDown = { controller.moveCommodoreUpOrDown(ctxTarget.id, moveUp = false) },
      onOpenSettings = { controller.profileTarget = Triple(ctxTarget, false, false) },
      onCreateTaskForce = { controller.openCreateTaskForceFor(ctxTarget) },
      onAddTheater = { controller.profileTarget = Triple(ctxTarget, true, true) },
      onDeleteCommodore = { controller.deleteCommodoreTarget = ctxTarget },
      onDismiss = { controller.contextCommodore = null },
    )
  }

  val moveTarget = controller.moveTargetCommodore
  if (moveTarget != null && controller.canManage) {
    MoveToSectionSheet(
      commodoreName = moveTarget.name,
      layout = sidebarLayout,
      currentSectionId = sidebarLayout.membership[moveTarget.id],
      labels = labels,
      onPickSection = { sectionId -> controller.moveCommodoreToSection(moveTarget.id, sectionId) },
      onCreateNewSection = {
        controller.createSectionForRowId = moveTarget.id
        controller.showCreateSectionDialog = true
      },
      onDismiss = { controller.moveTargetCommodore = null },
    )
  }

  if (controller.showCreateSectionDialog && controller.canManage) {
    val rowId = controller.createSectionForRowId
    SectionNameDialog(
      title = labels.createSection,
      initialName = "",
      confirmLabel = labels.create,
      labels = labels,
      onConfirm = { name ->
        controller.showCreateSectionDialog = false
        controller.createSectionForRowId = null
        controller.createSection(name, rowId)
      },
      onDismiss = {
        controller.showCreateSectionDialog = false
        controller.createSectionForRowId = null
      },
    )
  }

  val secMenu = controller.activeSectionMenu
  if (secMenu != null && controller.canManage) {
    val idx = sidebarLayout.sections.indexOfFirst { it.id == secMenu.id }
    SectionActionsSheet(
      section = secMenu,
      canMoveUp = idx > 0,
      canMoveDown = idx >= 0 && idx < sidebarLayout.sections.lastIndex,
      labels = labels,
      onRename = { controller.renameSectionTarget = secMenu },
      onMoveUp = { controller.reorderSection(secMenu.id, "up") },
      onMoveDown = { controller.reorderSection(secMenu.id, "down") },
      onDelete = { controller.deleteSectionTarget = secMenu },
      onDismiss = { controller.activeSectionMenu = null },
    )
  }

  val renameSec = controller.renameSectionTarget
  if (renameSec != null && controller.canManage) {
    SectionNameDialog(
      title = labels.renameSection,
      initialName = renameSec.name,
      confirmLabel = labels.save,
      labels = labels,
      onConfirm = { nextName ->
        controller.renameSectionTarget = null
        controller.renameSection(renameSec.id, nextName)
      },
      onDismiss = { controller.renameSectionTarget = null },
    )
  }

  val deleteSec = controller.deleteSectionTarget
  if (deleteSec != null && controller.canManage) {
    DeleteSectionConfirmDialog(
      section = deleteSec,
      labels = labels,
      onConfirm = {
        controller.deleteSectionTarget = null
        controller.deleteSection(deleteSec.id)
      },
      onDismiss = { controller.deleteSectionTarget = null },
    )
  }

  val delCommodore = controller.deleteCommodoreTarget
  if (delCommodore != null && controller.canManage) {
    CommodoreDeleteDialog(
      session = session,
      commodoreId = delCommodore.id,
      fallbackName = delCommodore.name,
      avatarLooks = avatarLooks,
      isKorean = isKorean,
      onDismiss = { controller.deleteCommodoreTarget = null },
      onDeleted = {
        controller.deleteCommodoreTarget = null
        onAfterDelete()
      },
    )
  }

  val profileEntry = controller.profileTarget
  if (profileEntry != null && controller.canManage) {
    val (item, focusTheaters, openBrowser) = profileEntry
    StandaloneCommodoreProfileDialog(
      session = session,
      commodoreId = item.id,
      title = if (focusTheaters) {
        if (isKorean) "작전 구역" else "Theaters"
      } else {
        labels.commodoreSettings
      },
      avatarLooks = avatarLooks,
      focusTheaters = focusTheaters,
      openFolderBrowserOnStart = openBrowser,
      isKorean = isKorean,
      onDismiss = { controller.profileTarget = null },
    )
  }
}

@Composable
private fun ContextMenuRow(
  icon: ImageVector,
  label: String,
  destructive: Boolean = false,
  onClick: () -> Unit,
) {
  val palette = rememberHomePalette()
  val tint = if (destructive) palette.statusError else palette.primaryText
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 52.dp)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 20.dp, vertical = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Icon(
      imageVector = icon,
      contentDescription = null,
      tint = if (destructive) palette.statusError else palette.secondaryText,
      modifier = Modifier.size(22.dp),
    )
    Text(
      text = label,
      style = MaterialTheme.typography.bodyLarge,
      color = tint,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
  }
}

@Composable
private fun SectionChoiceRow(
  label: String,
  selected: Boolean,
  onClick: () -> Unit,
) {
  val palette = rememberHomePalette()
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 50.dp)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 20.dp, vertical = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyLarge.copy(
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
      ),
      color = palette.primaryText,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (selected) {
      Icon(
        imageVector = Icons.Rounded.Check,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.primary,
        modifier = Modifier.size(20.dp),
      )
    }
  }
}
