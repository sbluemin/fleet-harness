import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { FolderIcon, PencilIcon, PlusIcon, TaskforceIcon, TrashIcon } from "./sidebar-menu-icons.js";

/** 사령관·TF 한 줄 — 서버가 내린 전체 순서(order)로 섞어 세운다. 행 id는 두 종류의 UUID를 함께 든다. */
type SideBarFace =
  | { readonly kind: "commodore"; readonly id: string; readonly section: SidebarCommodore }
  | { readonly kind: "taskforce"; readonly id: string; readonly row: TaskforceSummary };
export { theaterInitials } from "./theater-initials.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import {
  PopupPortal,
  getOwnerWindow,
  usePopupDismiss,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";

import type { ObjectiveRuntimeState } from "../../../execution/shared/client-contract.js";

import { useT, useConsoleLocale } from "../../../../core/client/src/i18n/index.js";
import { requestTaskforceCreate, requestTaskforceDelete, TASKFORCE_SURFACE_ID, TaskforceRowMenu, TaskforceStack, openTaskforce } from "../../../commodore/client/taskforce/taskforce.js";
import { loadTaskforce, readTaskforce, useTaskforces, useTaskforceUnreadCount } from "../../../commodore/client/taskforce/state.js";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { taskforceT } from "../../../commodore/client/taskforce/i18n.js";
import type { ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import { useSearchShortcutLabel } from "../../../../core/client/src/integration/shortcuts.js";
import { DirectoryBrowserModal } from "../../../../core/client/src/chrome/components/directory-browser-modal.js";
import { SidebarCountBadge } from "../../../../core/client/src/chrome/sidebar-count-badge.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { captureElementScrollSnapshot, getServerScrollMemory, restoreElementScrollSnapshot, type ScrollSnapshot } from "../../../../core/client/src/runtime/scroll-memory.js";
import { isCommodoreConversationActive, isCommodoreConversationOpen, openCommodoreConversation } from "../../../commodore/client/commodore-conversation.js";
import { requestCommodoreDelete } from "../../../commodore/client/commodore-delete-modal.js";
import { requestCommodoreCreate } from "../../../commodore/client/commodore-create-modal.js";
import { refreshCommodoreList, replaceCommodoreList, replaceSidebarOrder, setZoneCommodore, useCommodoreListFailed, useCommodoreListLoaded, useSidebarCommodores, useSidebarOrder, type SidebarCommodore } from "../../../commodore/client/commodore-list.js";
import { saveCommodoreOrder } from "../../../commodore/client/theaters-api.js";
import { commodoreSidebarBuckets } from "../../../commodore/client/sidebar-sections.js";
import { setCommodoreAlias } from "../../../../core/client/src/integration/api.js";
import { consumeSideBarAddTheater, openOnboarding } from "../../../../core/client/src/integration/store.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { resolveTheaterInboxAddress, TheaterContributionMenuItems } from "../theater-contributions.js";
import { openTheaterInbox } from "../theater-inbox/store.js";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { ApprovalSidebarEntry } from "../../../execution/client/approval/panel.js";
import { commodoreSectionDropFromPoint, type CommodoreSectionDrop, reorderTheaterIds, theaterDropIndexFromPoint } from "./objective-records-side-bar-hit-test.js";
import { CommodoreSidebarSection, CommodoreSectionMoveMenu, useCommodoreSidebarSections, type SidebarSectionsController } from "./commodore-sidebar-sections.js";
import { UnifiedSidebarList, type UnifiedStandingMenu } from "./unified-sidebar-sections.js";
import type { UnifiedSidebarRow } from "@fleet-console/protocol/desktop/console-section";
import { useUnifiedSidebar } from "./unified-sidebar.js";
import {
  useOptionalActiveServerStore,
  useOptionalSlotValue,
} from "../../../../core/client/src/runtime/screen-context.js";
import { consumePendingServerJump, usePendingServerJump } from "../../../../core/client/src/runtime/server-navigation.js";
import { restoreContextMenuFocus, useContextMenuKeyboard } from "./context-menu-keyboard.js";
import { useAvatarClaims } from "../avatars.js";
import { anchorElementAt, scrollMovesAnchor } from "../anchored-scroll-dismissal.js";
import { useConversationSubject } from "../conversation/conversation-slots.js";
import { closeConversationSurface, useConversationSurface } from "../conversation/conversation-surface-store.js";
import { ADMIRAL_SURFACE_ID, openAdmiralConversation, useAdmiralExperimentEnabled } from "../../../admiral/client/index.js";
import { useDeviceDisplaySettingsStore } from "../../../settings/client/global-settings-store.js";
import { COMMODORE_SURFACE_ID } from "../../../commodore/client/commodore-conversation-nav.js";
import { isCurrentObjectivePanelDrawerLayout, isObjectivePanelVisible, useObjectivePanelState } from "../../../commodore/client/commodore-objective-panel-store.js";
import { openObjectiveDetail } from "../../../objectives/client/unified-detail-nav.js";
import { SidebarCommanderList } from "../commander-tab/commander-sidebar-list.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import { createSidebarContextNavigator } from "./sidebar-context-navigator.js";
import { clusterHasPersonDecision } from "../../../objectives/shared/objective-clusters.js";
import { useClusterIndex } from "../objective-clusters.js";
import { ensureCommanderExpanded, noteCommanderNavigated, reselectCommander, useCommanderExpanded } from "./commander-expansion.js";
import { CommandBoardGlyph } from "../command-board/command-board.js";
import { useCommandBoardCounts, type CommandBoardCounts } from "../command-board/command-board-data.js";
import {
  clearCommandBoardWorldReturn,
  closeCommandBoard,
  openCommandBoard,
  toggleCommandBoard,
  useCommandBoardOpen,
} from "../command-board/command-board-store.js";
import { closeStageView, useActiveStageViewId } from "../conversation/stage-view-store.js";
import { ArchiveInlineButton } from "../archive/archive-entry.js";
import { shortcutCommandLabel, useShortcutOverrides } from "../../../../core/client/src/integration/shortcut-bindings.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { useSideBarState } from "./objective-records-side-bar-store.js";
import { SideBarResizeHandle, useSideBarResize } from "./side-bar-resize.js";
import {
  TheaterSectionHeader,
  type SideBarHead,
  type TheaterAliasEditing,
  type TheaterAvatarEditing,
} from "./theater-section-header.js";

/*
 * 왼쪽 사이드바 — 사령관 목록이다. 사령관마다 머리(아바타·이름·마지막 응답) 하나가 선다.
 * 왼쪽 배치일 때만 펼친 사령관 밑에 지휘관 목록이 선다. 펼침은 사령관을 옮길 때 정해지고(commander-expansion.ts),
 * 정렬·목록 위치는 머리의 호버 독이 맡는다. 오른쪽 배치이면 머리만 남고 목록은 오른쪽 사이드바(작업 탭)가 맡는다.
 */

interface ObjectiveRecordsSideBarProps {
  /** 대화 화면이 그리는 폭 상한(px). 저장된 폭 선호는 그대로 두고 그리는 폭만 깎는다. */
  readonly widthCap?: number;
  /** 맨 위 줄 오른쪽에 끼우는 단추들(대화 중심 화면의 검색·새로 만들기). */
  readonly topStripTrailing?: ReactNode;
  /** 고정 진입 행(「플러그인」) 바로 아래, 사령관 목록 위에 서는 셸의 기여(목록 실패 머신 바). */
  readonly navTrailing?: ReactNode;
  readonly objectiveRecords: readonly ObjectiveRecord[];
  /** 사령관 별칭 지정 — null 은 해제다. */
  readonly clampAlias: (value: string) => string;
  readonly onAddTheater: (commodoreId: string, path: string) => Promise<void>;
}

/** atCursor — 우클릭으로 열었으면 앵커는 커서 한 점이고 메뉴는 그 자리에 선다. 아니면(키·길게 누르기) 앵커 아래에 선다. */
interface ActiveContextMenu {
  readonly theaterId: string;
  readonly anchor: DOMRect;
  readonly returnFocus?: HTMLElement | null;
  readonly atCursor?: boolean;
  readonly focusFirst?: boolean;
}

interface TheaterDragState {
  readonly sourceTheaterId: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly currentY: number;
  readonly dragging: boolean;
  readonly dropIndex: number;
  readonly sectionDrop?: CommodoreSectionDrop | null;
}

interface TheaterActionsMenuProps {
  readonly sections: SidebarSectionsController;
  readonly theater: SideBarHead;
  readonly anchor: DOMRect;
  /** 앵커가 커서 한 점이다 — 메뉴 윗변을 커서에 두고, 아래가 모자라면 커서 위로 뒤집는다. */
  readonly atCursor?: boolean;
  readonly focusFirst?: boolean;
  readonly onDeleteCommodore?: (() => void) | undefined;
  readonly onAddTheater: () => void;
  readonly onEditSettings: () => void;
  readonly onClose: () => void;
}

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 34;
const AUTO_SCROLL_STEP_PX = 18;

/** 목표 행 툴팁·콤팩트 aria-label — 기본 단축키 문구 뒤에 0보다 큰 세부 항목만 ` · `로 이어 붙인다. */
export function formatCommandBoardSidebarTooltip(
  t: ReturnType<typeof useT>,
  counts: Pick<CommandBoardCounts, "review" | "overdue" | "asks" | "fresh">,
  shortcut: string,
): string {
  const base = t("commandBoard.sidebarTooltip", { shortcut });
  const details: string[] = [];
  if (counts.review > 0) details.push(t("commandBoard.sidebarTooltip.review", { n: counts.review }));
  if (counts.overdue > 0) details.push(t("commandBoard.sidebarTooltip.overdue", { n: counts.overdue }));
  if (counts.asks > 0) details.push(t("commandBoard.sidebarTooltip.asks", { n: counts.asks }));
  if (counts.fresh > 0) details.push(t("commandBoard.sidebarTooltip.fresh", { n: counts.fresh }));
  return details.length > 0 ? `${base} · ${details.join(" · ")}` : base;
}

export function ObjectiveRecordsSideBar({
  objectiveRecords,
  clampAlias,
  onAddTheater,
  widthCap,
  topStripTrailing,
  navTrailing,
}: ObjectiveRecordsSideBarProps) {
  const t = useT();
  useShortcutOverrides();
  const commandBoardOpen = useCommandBoardOpen();
  const commandBoardCounts = useCommandBoardCounts();
  const commandBoardShortcut = shortcutCommandLabel("console.command-board");
  const commandBoardTooltip = formatCommandBoardSidebarTooltip(t, commandBoardCounts, commandBoardShortcut);
  const commandBoardBadgeTone = commandBoardCounts.overdue > 0 ? "danger" : "warn";
  const rootRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);
  const sideBar = useSideBarState();
  // 좁은 창(대화 화면)에서는 아바타만 남은 열로 물러난다 — 사람이 정한 폭은 그대로 기억된다.
  const compact = sideBar.compact;
  const width = compact ? sideBar.compactWidth : widthCap === undefined ? sideBar.width : Math.min(sideBar.width, widthCap);
  const surface = useConversationSurface();
  const expandedCommanders = useCommanderExpanded();
  const hideSidebarCommanders = useDeviceDisplaySettingsStore().state?.sidebarHideCommanders === true;
  const sidebarSections = useCommodoreSidebarSections();
  const unified = useUnifiedSidebar();
  const activeServerStore = useOptionalActiveServerStore();
  const activeServerLabel = useOptionalSlotValue(activeServerStore?.connection.label ?? null, null);
  const activeServerStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  const activeServerManaged = useManagedServer(activeServerStore);
  const pendingJump = usePendingServerJump(activeServerStore?.id ?? null);
  // Desktop 다중 서버 길이 통합 배치를 활성화하면 서버 머리글 없이 한 벌로 그린다. 브라우저는 아래 로컬 경로 그대로다.
  const unifiedReady = unified.active && unified.layout !== null;
  const sidebarSectionsRef = useRef(sidebarSections);
  const { objectiveRecordRuntime, objectiveRecordsHydrated, pendingSideBarAddTheater, activeObjectiveId } = useConsoleState();
  const [drag, setDrag] = useState<TheaterDragState | null>(null);
  const dragRef = useRef<TheaterDragState | null>(null);
  const orderedTheaterIdsRef = useRef<string[]>([]);
  const contextMenuReturnFocusRef = useRef<HTMLElement | null>(null);
  const [activeContextMenu, setActiveContextMenu] = useState<ActiveContextMenu | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserCommodoreId, setBrowserCommodoreId] = useState<string | null>(null);
  const [addFailure, setAddFailure] = useState<string | null>(null);
  const [aliasEditingTheaterId, setAliasEditingTheaterId] = useState<string | null>(null);
  const [avatarEditing, setAvatarEditing] = useState<{ readonly theaterId: string; readonly request: number } | null>(null);
  const [aliasError, setAliasError] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [pendingOrder, setPendingOrder] = useState<readonly string[] | null>(null);
  const { resizing, snapping, onPointerDown: onResizePointerDown } = useSideBarResize();
  const surfaceOwner = typeof surface?.params.commodoreId === "string" ? surface.params.commodoreId : null;
  const selectedTaskforceId = surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof surface.params.taskforceId === "string" ? surface.params.taskforceId : null;
  const subjectOwner = useConversationSubject()?.commodoreId ?? null;
  const objectiveOwner = objectiveRecords.find((record) => record.id === activeObjectiveId)?.commodoreId ?? null;
  // 활성 Objective 만으로 목록을 매달면, 목록을 누르는 pointerdown 이 그 활성을 푸는 순간 목록이 사라졌다가 되살아난다.
  const owningCommodoreId = selectedTaskforceId
    ? null
    : (surface ? surfaceOwner ?? subjectOwner : subjectOwner ?? objectiveOwner);
  // 사령관을 옮길 때마다(활성 소유자가 바뀔 때마다) 펼침 묶음이 정해진다 — 헤더를 누른 이동뿐 아니라 팔레트·링크 이동도 같다.
  // 그리기 전에 반영해 옮긴 사령관의 목록이 접힌 채 한 프레임 비치지 않게 한다.
  useLayoutEffect(() => {
    if (owningCommodoreId !== null) noteCommanderNavigated(owningCommodoreId);
  }, [owningCommodoreId]);
  // 몽글 아바타 처음 배정 — 사이드바 한 곳이 사령관·Objective 이 처음 보일 때 묶음째 뽑아 저장한다.
  useAvatarClaims();
  const registry = useFeatureRegistry();
  const screenContext = useSyncExternalStore(
    registry.theWorld.subscribeActive,
    registry.theWorld.getContext,
    registry.theWorld.getContext,
  );
  const activeStageViewId = useActiveStageViewId();
  const stageViewOpen = activeStageViewId !== null && registry.stageViews.some((view) => view.id === activeStageViewId);
  const stageOverlayOpen = commandBoardOpen || stageViewOpen;
  const panel = useObjectivePanelState(surfaceOwner);
  const selectedObjectiveFor = (owner: string) => {
    if (stageOverlayOpen) return null;
    if (surface?.surfaceId === COMMODORE_SURFACE_ID) {
      return owner === surfaceOwner && panel.expandedObjectiveId && isObjectivePanelVisible(owner, true, isCurrentObjectivePanelDrawerLayout())
        ? panel.expandedObjectiveId : null;
    }
    if (typeof surface?.params.objectiveId === "string" && surfaceOwner === owner) return surface.params.objectiveId;
    return objectiveOwner === owner ? activeObjectiveId : null;
  };

  // 사이드바 행은 사령관과 TF 한 목록이다 — 서버가 내린 전체 순서(order)로 섞어 세운다.
  // 순위에 없는 행(저장 전 새 행)은 뒤에 붙는다. TF 미리보기가 비었으면 원장을 읽어 채운다.
  const commodoreSections = useSidebarCommodores(objectiveRecords, t("sidebar.commodore.fallback"));
  const commodoresLoaded = useCommodoreListLoaded();
  const tfStanding = taskforceT(useConsoleLocale());
  const tfSummaries = useTaskforces();
  const sidebarOrder = useSidebarOrder();
  useEffect(() => {
    for (const row of tfSummaries) {
      const snapshot = readTaskforce(row.id);
      if (!snapshot.loaded && !snapshot.error && row.preview && (!row.preview.text.trim() || row.preview.speaker.kind === "system" && row.preview.speaker.code !== "created")) void loadTaskforce(row.id);
    }
  }, [tfSummaries]);
  // 서버별 사이드바 스크롤 기억(`core:scroll-memory`, 메모리 전용) — 서버 전환 뒤에도 보던 자리를 복원한다.
  const sidebarScrollBindingRef = useRef<string | null>(null);
  const pendingSidebarScrollRef = useRef<ScrollSnapshot | null>(null);
  const sidebarReady = commodoresLoaded && objectiveRecordsHydrated;
  useLayoutEffect(() => {
    const list = listRef.current;
    const bindingId = activeServerStore ? `${activeServerStore.id}\0sidebar:wide` : null;
    if (sidebarScrollBindingRef.current !== bindingId) {
      sidebarScrollBindingRef.current = bindingId;
      const saved = activeServerStore ? getServerScrollMemory(activeServerStore).read("sidebar:wide") : null;
      pendingSidebarScrollRef.current = saved;
      if (!saved && list) {
        list.scrollTop = 0;
      }
    }
    const pending = pendingSidebarScrollRef.current;
    if (!pending || !list || !sidebarReady || list.clientHeight === 0) return;
    restoreElementScrollSnapshot(list, pending);
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    if (maxScroll >= pending.scrollTop || pending.scrollTop === 0) {
      pendingSidebarScrollRef.current = null;
    }
  }, [activeServerStore, sidebarReady, commodoreSections.length, tfSummaries.length, expandedCommanders]);
  useEffect(() => {
    const list = listRef.current;
    if (!list || !activeServerStore) return;
    const memory = getServerScrollMemory(activeServerStore);
    const cancelPending = () => { pendingSidebarScrollRef.current = null; };
    const onScroll = () => {
      if (pendingSidebarScrollRef.current !== null || list.clientHeight === 0) return;
      if (list.scrollHeight <= list.clientHeight && list.scrollTop === 0) return;
      const captured = captureElementScrollSnapshot(list, 0);
      memory.save("sidebar:wide", { ...captured, following: false });
    };
    list.addEventListener("wheel", cancelPending, { passive: true });
    list.addEventListener("touchmove", cancelPending, { passive: true });
    list.addEventListener("pointerdown", cancelPending, { passive: true });
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      list.removeEventListener("wheel", cancelPending);
      list.removeEventListener("touchmove", cancelPending);
      list.removeEventListener("pointerdown", cancelPending);
      list.removeEventListener("scroll", onScroll);
    };
  }, [activeServerStore]);
  const faces = useMemo((): readonly SideBarFace[] => {
    const order = pendingOrder ?? sidebarOrder;
    const rank = (id: string) => { const index = order.indexOf(id); return index === -1 ? order.length : index; };
    return [
      ...commodoreSections.map((section): SideBarFace => ({ kind: "commodore", id: section.commodoreId, section })),
      ...tfSummaries.map((row): SideBarFace => ({ kind: "taskforce", id: row.id, row })),
    ].sort((left, right) => rank(left.id) - rank(right.id));
  }, [commodoreSections, tfSummaries, pendingOrder, sidebarOrder]);
  const hasSections = sidebarSections.layout.sections.length > 0;
  const sidebarBuckets = commodoreSidebarBuckets(sidebarSections.layout, faces, (face) => face.id);
  // 접힌 머리에도 남는 결정 대기 — 사람에게 넘긴 기준·검토·후속이 있는 사령관 UUID. 펼친 목록의 줄과 같은
  // 묶음 판정(`clusterHasPersonDecision`)이라, 채팅을 열어 보고 답 없이 떠나도 머리의 아바타 상태가 유지된다.
  const clusterIndex = useClusterIndex();
  const personDecisionOwners = useMemo(() => {
    const owners = new Set<string>();
    for (const cluster of clusterIndex.clusters) {
      if (cluster.commodoreId !== undefined && clusterHasPersonDecision(cluster)) owners.add(cluster.commodoreId);
    }
    return owners;
  }, [clusterIndex]);
  const contextMenuFace: SideBarFace | null = activeContextMenu
    ? faces.find((face) => face.id === activeContextMenu.theaterId) ?? null
    : null;

  // window 이벤트 핸들러에서 commit 시점 최신값을 읽기 위해 매 렌더 ref를 동기화한다.
  useEffect(() => {
    orderedTheaterIdsRef.current = faces.map((face) => face.id);
    sidebarSectionsRef.current = sidebarSections;
  });

  const updateDrag = (next: TheaterDragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  // drag 시작(pointerId가 생김)에만 window 리스너 3개를 등록하고, drag 종료 시 정확히 3개 해제한다.
  const dragPointerId = drag?.pointerId ?? null;
  useEffect(() => {
    if (dragPointerId === null) return;

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      const current = dragRef.current;
      if (!current) return;
      if (event.buttons === 0) {
        updateDrag(null);
        return;
      }
      const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (!current.dragging && distance < DRAG_THRESHOLD_PX) return;
      if (current.dragging) event.preventDefault();
      autoScrollSideBar(event.clientY, listRef.current);
      const dropIndex = theaterDropIndexFromPoint(event.clientY, orderedTheaterIdsRef.current, listRef.current, current.sourceTheaterId);
      const sectionDrop = sidebarSectionsRef.current.layout.sections.length
        ? commodoreSectionDropFromPoint(event.clientX, event.clientY, listRef.current, current.sourceTheaterId) : undefined;
      updateDrag({ ...current, currentY: event.clientY, dragging: true, dropIndex, sectionDrop });
    };

    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      const snap = dragRef.current;
      updateDrag(null);
      if (!snap?.dragging) return;
      if (sidebarSectionsRef.current.layout.sections.length) {
        if (snap.sectionDrop) void sidebarSectionsRef.current.run({ op: "move", rowId: snap.sourceTheaterId, ...snap.sectionDrop });
        return;
      }
      const nextTheaterIds = reorderTheaterIds(orderedTheaterIdsRef.current, snap.sourceTheaterId, snap.dropIndex);
      if (nextTheaterIds.join("\0") === orderedTheaterIdsRef.current.join("\0")) return;
      setOrderError(null);
      setPendingOrder(nextTheaterIds);
      void saveCommodoreOrder({ commodoreIds: nextTheaterIds }).then((result) => {
        replaceCommodoreList(result.commodores);
        replaceSidebarOrder(result.order);
        setPendingOrder(null);
      }).catch(() => {
        setPendingOrder(null);
        setOrderError(t("sidebar.commodore.orderFailed"));
      });
    };

    const onCancel = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      updateDrag(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);

    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [dragPointerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const beginTheaterPointerDrag = (event: ReactPointerEvent<HTMLDivElement>, theaterId: string) => {
    if (event.button !== 0) return;
    const orderedTheaterIds = orderedTheaterIdsRef.current;
    if (!orderedTheaterIds.includes(theaterId)) return;
    setActiveContextMenu(null);
    updateDrag({
      sourceTheaterId: theaterId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentY: event.clientY,
      dragging: false,
      dropIndex: orderedTheaterIds.indexOf(theaterId),
    });
  };

  // 사령관 메뉴는 누른 그 사령관을 대상으로 한다(전환하지 않는다). 길게 누르기는 손가락이 아직 머리 위에 있을 때 열리므로,
  // 그 누름이 세워 둔 끌기 대기를 거둔다 — 메뉴가 열린 뒤 손가락이 미끄러져도 사령관이 옮겨지지 않는다.
  const openTheaterMenu = (theaterId: string, anchor: DOMRect, returnFocus: HTMLElement | null, atCursor: boolean, focusFirst = false) => {
    if (dragRef.current && !dragRef.current.dragging) updateDrag(null);
    setActiveContextMenu({ theaterId, anchor, returnFocus, atCursor, focusFirst });
  };

  const openTheaterBrowser = (commodoreId: string) => {
    setActiveContextMenu(null);
    setBrowserCommodoreId(commodoreId);
    setAddFailure(null);
    setBrowserOpen(true);
  };

  const cancelTheaterBrowser = () => {
    setBrowserOpen(false);
    setBrowserCommodoreId(null);
  };

  const confirmTheaterBrowser = (path: string) => {
    const commodoreId = browserCommodoreId;
    setBrowserOpen(false);
    setBrowserCommodoreId(null);
    if (!commodoreId) return;
    void onAddTheater(commodoreId, path).catch((error: unknown) => {
      setAddFailure(error instanceof Error ? error.message : String(error));
    });
  };

  const popup = usePopupLayer();
  const closeActiveContextMenu = useCallback(() => {
    const returnFocus = activeContextMenu?.returnFocus ?? null;
    setActiveContextMenu(null);
    restoreContextMenuFocus(returnFocus, popup?.getPopupDocument() ?? null, popup?.screenDocument ?? document);
  }, [activeContextMenu, popup]);
  contextMenuReturnFocusRef.current = activeContextMenu?.returnFocus ?? null;
  useContextMenuKeyboard({
    open: activeContextMenu !== null,
    menuSelector: '.side-bar-theater-menu[role="menu"]',
    returnFocusRef: contextMenuReturnFocusRef,
    focusFirst: activeContextMenu?.focusFirst,
    onEscape: closeActiveContextMenu,
  });

  const reselectCommodoreInConsole = (commodoreId: string) => {
    if (stageOverlayOpen) return;
    if (commodoreId !== owningCommodoreId) return;
    if (hideSidebarCommanders) return;
    if (isCommodoreConversationActive() && !isCommodoreConversationOpen(commodoreId)) {
      ensureCommanderExpanded(commodoreId);
      return;
    }
    reselectCommander(commodoreId);
  };

  const sidebarNav = createSidebarContextNavigator({
    theWorld: registry.theWorld,
    openCommodoreInConsole: (commodoreId, returnFocus, wasOverlayOpen) => {
      if (!wasOverlayOpen) reselectCommodoreInConsole(commodoreId);
      setZoneCommodore(commodoreId);
      selectBrowserSpaceForCommodore(commodoreId);
      if (openCommodoreConversation(commodoreId)) return;
      const address = resolveTheaterInboxAddress(registry.theaterContributions, commodoreId);
      openTheaterInbox({ theaterId: commodoreId, ...address, returnFocus });
    },
    reselectCommodoreInConsole,
    syncCommodoreInWorld: (commodoreId) => {
      setZoneCommodore(commodoreId);
      selectBrowserSpaceForCommodore(commodoreId);
      openCommodoreConversation(commodoreId);
    },
    openObjectiveInConsole: (commodoreId, objectiveId) => {
      openCommanderConversation(commodoreId, objectiveId);
      selectBrowserSpaceForCommodore(commodoreId);
    },
    openTaskforceInConsole: openTaskforce,
    syncTaskforceInWorld: (taskforceId) => openTaskforce(taskforceId, { focusComposer: false }),
    closeStageView,
  });

  // 활성 사령관을 한 번 더 골랐다 — 머리의 이름 쪽이든 아바타(표식) 쪽이든 현재 화면 컨텍스트 맵이 처리한다.
  const reselectActiveCommodore = (commodoreId: string) => {
    sidebarNav.reselectCommodore(commodoreId);
  };

  // 사령관 머리 — 현재 화면 컨텍스트("console" vs "world")에 따라 일반 콘솔 대화 또는 인월드 점프로 분배한다.
  const openTheaterHeaderInbox = (theater: SideBarHead, returnFocus: HTMLElement | null) => {
    setActiveContextMenu(null);
    const wasOverlayOpen = stageOverlayOpen;
    closeCommandBoard();
    closeStageView();
    sidebarNav.openCommodore(theater.id, returnFocus, wasOverlayOpen);
  };

  // 통합 배치에서 집 행을 지금 문서(집)에서 여는 일 — 로컬 사령관 머리 열기와 같다.
  const openUnifiedHomeCommodore = (row: { readonly commodoreId: string; readonly name: string }) => {
    openTheaterHeaderInbox({
      id: row.commodoreId,
      label: row.name,
      createdAt: "",
      lastOpenedAt: "",
      activeAdmiralCount: 0,
      commodore: { id: row.commodoreId },
    }, null);
  };

  // "Theater 추가" 요청 소비(팔레트) — 그 사령관의 폴더 브라우저를 연다.
  useEffect(() => {
    const commodoreId = pendingSideBarAddTheater;
    if (!commodoreId) return;
    consumeSideBarAddTheater();
    openTheaterBrowser(commodoreId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSideBarAddTheater]);

  const startAliasEdit = (theaterId: string) => {
    setActiveContextMenu(null);
    setAvatarEditing(null);
    setAliasEditingTheaterId(theaterId);
  };
  // 「사령관 설정」 — 이름은 F2·이름 더블클릭이 맡고, 메뉴는 우측 패널 머리와 같은 아바타 편집기를 행의 아바타 자리에 연다.
  const startAvatarEdit = (theaterId: string) => {
    setActiveContextMenu(null);
    setAliasEditingTheaterId(null);
    setAvatarEditing((current) => ({ theaterId, request: (current?.request ?? 0) + 1 }));
  };
  const finishAvatarEdit = (theaterId: string) => {
    setAvatarEditing((current) => (current?.theaterId === theaterId ? null : current));
  };
  const finishAliasEdit = (theaterId: string, alias: string | null | undefined) => {
    setAliasEditingTheaterId((current) => (current === theaterId ? null : current));
    if (alias !== undefined) {
      setAliasError(null);
      void setCommodoreAlias(theaterId, alias).then(() => refreshCommodoreList()).catch(() => setAliasError(t("sidebar.commodore.aliasFailed")));
    }
  };
  const aliasEditingFor = (theaterId: string): TheaterAliasEditing & TheaterAvatarEditing => ({
    clampAlias,
    editingAlias: aliasEditingTheaterId === theaterId,
    onStartAliasEdit: startAliasEdit,
    onFinishAliasEdit: finishAliasEdit,
    editingAvatar: avatarEditing?.theaterId === theaterId,
    avatarEditRequest: avatarEditing?.request ?? 0,
    onFinishAvatarEdit: finishAvatarEdit,
  });

  // 통합 행의 서 있는 콘솔 동작 — 항목과 조건은 비통합 분기의 TheaterActionsMenu와 같고, 로컬 섹션 옮기기만
  // 통합 이동·새 섹션(행 ⋯ 메뉴 앞부분)으로 갈음한다. 다른 머신 행에는 주지 않는다.
  const standingTheaterFor = (row: UnifiedSidebarRow): SideBarHead => {
    const face = faces.find((item) => item.kind === "commodore" && item.section.commodoreId === row.commodoreId);
    const section = face?.kind === "commodore" ? face.section : null;
    return {
      id: row.commodoreId,
      label: section?.alias ?? section?.label ?? row.name,
      createdAt: "",
      lastOpenedAt: "",
      activeAdmiralCount: 0,
      commodore: { id: row.commodoreId, ...(section?.alias ? { alias: section.alias } : {}) },
    };
  };
  const admiralEnabled = useAdmiralExperimentEnabled();
  const standingMenu: UnifiedStandingMenu = {
    renderHeader: (row, frame) => {
      const taskforce = row.commodoreId.startsWith("taskforce:") ? tfSummaries.find((item) => `taskforce:${item.id}` === row.commodoreId) : null;
      if (taskforce) return <TheaterSectionHeader theater={{ id: taskforce.id, label: taskforce.name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0 }}
        active={!stageOverlayOpen && taskforce.id === selectedTaskforceId} lastResponse={previewPlainText(taskforce.preview?.text ?? "") || taskforce.topic}
        editingAlias={false} clampAlias={clampAlias} onStartAliasEdit={() => {}} onFinishAliasEdit={() => {}}
        showStatusLiveTick={false} liveOverride={taskforce.judging.length > 0 && !taskforce.chainPaused} selectedOverride={!stageOverlayOpen && taskforce.id === selectedTaskforceId}
        dragging={frame.dragging} dropTarget={frame.dropTarget} dragOffsetY={frame.dragOffsetY}
        accessory={<><TaskforceUnreadAccessory summary={taskforce} />{frame.accessory}</>} onOpenInbox={() => sidebarNav.openTaskforce(taskforce.id)} onContextMenu={frame.onMenu} menuTarget={frame.menuTarget} onPointerDragStart={frame.onPointerDragStart}
        avatarOverride={<span className="side-bar-theater-anchor is-avatar" aria-hidden="true"><TaskforceStack members={taskforce.members} judging={taskforce.judging} /></span>} />;
      const theater = standingTheaterFor(row);
      return <TheaterSectionHeader theater={theater} active={!stageOverlayOpen && theater.id === owningCommodoreId} selectedOverride={!stageOverlayOpen && theater.id === owningCommodoreId}
        lastResponse={commodoreSections.find((section) => section.commodoreId === theater.id)?.lastResponse?.text}
        onReselect={() => reselectActiveCommodore(theater.id)} onMarkSelect={() => selectBrowserSpaceForCommodore(theater.id)} {...aliasEditingFor(theater.id)}
        showStatusLiveTick={countAwaitingObjectiveRecords(objectiveRecords.filter((record) => record.commodoreId === theater.id), objectiveRecordRuntime) > 0}
        hasPersonDecision={personDecisionOwners.has(theater.id)} dragging={frame.dragging} dropTarget={frame.dropTarget}
        accessory={frame.accessory} dragOffsetY={frame.dragOffsetY} onOpenInbox={openTheaterHeaderInbox} onContextMenu={frame.onMenu}
        menuTarget={frame.menuTarget} onPointerDragStart={frame.onPointerDragStart} />;
    },
    renderCommanders: (row) => {
      if (hideSidebarCommanders || row.commodoreId.startsWith("taskforce:")) return null;
      const expanded = expandedCommanders.has(row.commodoreId);
      const selected = selectedObjectiveFor(row.commodoreId);
      return expanded ? <div className="side-bar-commander-list" data-keep-objective-active="">
        <SidebarCommanderList commodoreId={row.commodoreId} selectedId={selected} />
      </div> : null;
    },
    renderItems: (row, onClose, opener) => {
      if (row.commodoreId.startsWith("taskforce:")) return <button type="button" role="menuitem" className="theater-menu-item theater-menu-forget" onClick={() => { onClose(); requestTaskforceDelete(row.commodoreId.slice("taskforce:".length)); }}>
        <span className="theater-menu-check" aria-hidden="true"><TrashIcon /></span><span className="theater-menu-label">{tfStanding("taskforce.delete")}</span>
      </button>;
      const theater = standingTheaterFor(row);
      return <>
        <div className="theater-menu-divider" aria-hidden="true" />
        <button type="button" role="menuitem" className="theater-menu-item theater-menu-settings" onClick={() => { onClose(); startAvatarEdit(row.commodoreId); }}>
          <span className="theater-menu-check" aria-hidden="true"><PencilIcon /></span>
          <span className="theater-menu-label">{t("sidebar.commodore.settings")}</span>
        </button>
        <div className="theater-menu-divider" aria-hidden="true" />
        <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); requestTaskforceCreate(row.commodoreId); }}>
          <span className="theater-menu-check" aria-hidden="true"><TaskforceIcon /></span>
          <span className="theater-menu-label">{tfStanding("taskforce.fromCommodore")}</span>
        </button>
        <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); openTheaterBrowser(row.commodoreId); }}>
          <span className="theater-menu-check" aria-hidden="true"><FolderIcon /></span>
          <span className="theater-menu-label">{t("sidebar.commodore.addTheater")}</span>
        </button>
        <TheaterContributionMenuItems theater={theater} onClose={onClose} />
        <div className="theater-menu-divider" aria-hidden="true" />
        <button type="button" role="menuitem" className="theater-menu-item theater-menu-forget" onClick={() => { onClose(); requestCommodoreDelete(row.commodoreId, opener); }}>
          <span className="theater-menu-check" aria-hidden="true"><TrashIcon /></span>
          <span className="theater-menu-label">{t("sidebar.commodore.delete")}</span>
        </button>
      </>;
    },
  };

  // 비활성 서버의 사령관·지휘관 클릭으로 전환 도착한 경우, 대상 서버 목록이 수화되는 즉시 그 대화로 이동한다.
  useEffect(() => {
    if (!pendingJump || !activeServerStore || pendingJump.serverId !== activeServerStore.id) return;
    if (!commodoresLoaded) return;
    if (pendingJump.commanderId !== null && !objectiveRecordsHydrated) return;
    const consumed = consumePendingServerJump(activeServerStore.id);
    if (!consumed) return;
    clearCommandBoardWorldReturn(activeServerStore);
    registry.theWorld.unload();
    if (commandBoardOpen) closeCommandBoard();
    if (stageViewOpen) closeStageView();
    if (consumed.commanderId !== null) {
      const targetRecord = objectiveRecords.find((record) => record.id === consumed.commanderId);
      if (targetRecord?.commodoreId === consumed.commodoreId) {
        openObjectiveDetail({ objectiveId: targetRecord.id, commodoreId: consumed.commodoreId });
        return;
      }
    }
    if (consumed.commodoreId.startsWith("taskforce:")) {
      openTaskforce(consumed.commodoreId.slice("taskforce:".length));
      return;
    }
    const targetCommodore = commodoreSections.find((item) => item.commodoreId === consumed.commodoreId);
    if (targetCommodore) {
      openCommodoreConversation(targetCommodore.commodoreId);
    }
  }, [activeServerStore, commandBoardOpen, commodoreSections, commodoresLoaded, objectiveRecords, objectiveRecordsHydrated, pendingJump, registry.theWorld, stageViewOpen]);

  const prevAdmiralEnabledRef = useRef<boolean | null>(null);
  useEffect(() => {
    const prev = prevAdmiralEnabledRef.current;
    prevAdmiralEnabledRef.current = admiralEnabled;
    if (admiralEnabled) {
      if (prev === false || (prev === null && surface === null && activeObjectiveId === null && !commandBoardOpen && !stageViewOpen)) {
        closeCommandBoard();
        closeStageView();
        openAdmiralConversation();
      }
    } else if (prev === true) {
      closeConversationSurface(ADMIRAL_SURFACE_ID);
    }
  }, [activeObjectiveId, admiralEnabled, commandBoardOpen, stageViewOpen, surface]);

  const topEntries: ReactNode[] = [];
  const lastTopEntries: ReactNode[] = [];
  const beforeCommodoreEntries: ReactNode[] = [];
  for (const { id, placement, render: Render } of registry.sidebarTopEntries) {
    const entries = placement === "before-commodores"
      ? beforeCommodoreEntries
      : placement === "last"
        ? lastTopEntries
        : topEntries;
    entries.push(<FeatureErrorBoundary key={id} fallback={null}><Render compact={compact} /></FeatureErrorBoundary>);
  }

  return (
    <aside
      className={`objective-records-side-bar${compact ? " is-compact" : ""}`}
      ref={rootRef}
      data-testid={admiralEnabled ? "admiral-commodore-sidebar" : undefined}
      data-screen-context={screenContext}
      data-active-server-id={activeServerStore?.id}
      data-active-server-label={activeServerLabel ?? undefined}
      data-active-server-status={activeServerStatus ?? undefined}
      data-resizing={resizing ? "true" : undefined}
      data-snapping={snapping ? "true" : undefined}
      style={{ "--side-bar-width": `${width}px` } as CSSProperties}
    >
      <div className="side-bar-top-strip is-compact">
        <span className="side-bar-top-strip-spacer" aria-hidden="true" />
        {topStripTrailing}
      </div>

      <div className={`side-bar-nav-wrap${compact ? " is-compact" : ""}`}>
        <ApprovalSidebarEntry compact={compact} />
        {topEntries}
        {compact ? (
          <button
            type="button"
            className={`side-bar-command-board-compact${commandBoardOpen ? " is-active" : ""}`}
            aria-pressed={commandBoardOpen}
            aria-label={commandBoardTooltip}
            title={commandBoardTooltip}
            onClick={() => sidebarNav.openConsoleSurface(openCommandBoard, toggleCommandBoard)}
          >
            <CommandBoardGlyph size={16} />
            <SidebarCountBadge
              count={commandBoardCounts.attention}
              compact
              tone={commandBoardBadgeTone}
              className="side-bar-command-board-compact-count"
            />
          </button>
        ) : (
          <div className="side-bar-command-board-line">
          <button
            type="button"
            className={`side-bar-command-board-row${commandBoardOpen ? " is-active" : ""}`}
            aria-pressed={commandBoardOpen}
            title={commandBoardTooltip}
            onClick={() => sidebarNav.openConsoleSurface(openCommandBoard, toggleCommandBoard)}
          >
            <span className="side-bar-command-board-icon" aria-hidden="true"><CommandBoardGlyph size={15} /></span>
            <span className="side-bar-command-board-label">{t("commandBoard.title")}</span>
            <SidebarCountBadge
              count={commandBoardCounts.attention}
              tone={commandBoardBadgeTone}
              className="side-bar-command-board-count"
            />
          </button>
          {/* 목표를 보는 자리에서 바로 보관함을 연다 — 하단 메뉴의 보관함과 같은 시트다. */}
          <ArchiveInlineButton />
          </div>
        )}
        {lastTopEntries}
        {navTrailing}
      </div>

      {beforeCommodoreEntries.length > 0 ? (
        <div className={`side-bar-before-commodores${compact ? " is-compact" : ""}`} data-testid="side-bar-before-commodores">
          {beforeCommodoreEntries}
        </div>
      ) : null}

      <div className="side-bar-wide">
      {addFailure ? <p className="side-bar-theater-error" role="alert">{addFailure}</p> : null}
      {aliasError ? <p className="side-bar-theater-error" role="alert">{aliasError}</p> : null}
      {orderError ? <p className="side-bar-theater-error" role="alert">{orderError}</p> : null}
      {sidebarSections.error ? <p className="side-bar-theater-error" role="alert">{t("sidebar.commodoreSection.error")}</p> : null}
      <ol className="objective-records-side-bar-chips" ref={listRef} aria-label={t("sidebar.list.aria")}>
        {unifiedReady ? <>
          <UnifiedSidebarList list={() => listRef.current} unified={unified}
            standingCommodores={faces.map((face): SidebarCommodore => face.kind === "commodore" ? face.section : { commodoreId: `taskforce:${face.id}`, label: face.row.name, theaters: [] })}
            commodoresLoaded={commodoresLoaded}
            owningCommodoreId={selectedTaskforceId ? `taskforce:${selectedTaskforceId}` : owningCommodoreId} onOpenHomeCommodore={openUnifiedHomeCommodore} standingMenu={standingMenu} />
          {unified.rows.length === 0 && faces.length === 0 && commodoresLoaded && activeServerManaged.canCreate ? <SideBarStarter compact={compact} /> : null}
        </> : <>
        {sidebarBuckets.map((bucket) => {
          const rows = bucket.rows.map((face) => {
          const theaterIndex = faces.indexOf(face);
          const isTheaterDragging = drag?.sourceTheaterId === face.id && drag.dragging;
          const theaterDragOffsetY = isTheaterDragging ? drag.currentY - drag.startY : 0;
          const theaterDropBefore = hasSections ? drag?.sectionDrop?.targetId === face.id && !drag.sectionDrop.after
            : drag !== null && drag.dragging && drag.sourceTheaterId !== face.id && drag.dropIndex === theaterIndex;
          const theaterDropAfter = hasSections ? drag?.sectionDrop?.targetId === face.id && drag.sectionDrop.after === true
            : drag !== null && drag.dragging && drag.sourceTheaterId !== face.id && theaterIndex === faces.length - 1 && drag.dropIndex === faces.length;
          // TF 행은 사령관 행과 같은 카드·드래그·섹션 소속을 쓰고, 내용만 TF 것(멤버 묶음·이름·미리보기·판단 중)을 세운다.
          if (face.kind === "taskforce") {
            const selected = !stageOverlayOpen && face.id === selectedTaskforceId;
            return (
              <TaskforceFaceRow
                key={face.id}
                face={face}
                selected={selected}
                dragging={isTheaterDragging}
                dragOffsetY={theaterDragOffsetY}
                dropBefore={theaterDropBefore}
                dropAfter={theaterDropAfter}
                menuTarget={activeContextMenu?.theaterId === face.id}
                clampAlias={clampAlias}
                onOpen={() => sidebarNav.openTaskforce(face.id)}
                onMenu={(anchor, returnFocus, atCursor, focusFirst) => openTheaterMenu(face.id, anchor, returnFocus, atCursor, focusFirst)}
                onPointerDragStart={beginTheaterPointerDrag}
              />
            );
          }
          const theater: SideBarHead = {
            id: face.section.commodoreId,
            label: face.section.alias ?? face.section.label,
            createdAt: "",
            lastOpenedAt: "",
            activeAdmiralCount: 0,
            commodore: { id: face.section.commodoreId, ...(face.section.alias ? { alias: face.section.alias } : {}) },
          };
          const commanderRecords = objectiveRecords.filter((objectiveRecord) => objectiveRecord.commodoreId === theater.id);
          const waitingCount = countAwaitingObjectiveRecords(commanderRecords, objectiveRecordRuntime);
          // 사령관 섹션의 지휘관 목록 펼침 — 펼침 묶음은 사령관을 옮길 때 정해진다. 접힌 섹션은 마운트하지 않는다.
          // 아바타만 서는 좁은 열이나 지휘관 숨김 설정에서는 목록을 두지 않는다 — 창을 넓히거나 숨김을 끄면 저장된 펼침대로 돌아온다.
          const sectionExpanded = !compact && !hideSidebarCommanders && expandedCommanders.has(theater.id);
          // 가운데 채팅이 가리키는 지휘관 — 왼쪽 목록이 이 선택을 말한다.
          const selectedCommanderId = selectedObjectiveFor(theater.id);
          return (
            <li
              key={theater.id}
              className={[
                "side-bar-theater-section",
                !stageOverlayOpen && theater.id === owningCommodoreId ? "side-bar-theater-section--active" : "",
                theaterDropBefore ? "side-bar-theater-section--drop-before" : "",
                theaterDropAfter ? "side-bar-theater-section--drop-after" : "",
              ].filter(Boolean).join(" ")}
              data-theater-id={theater.id}
            >
              <TheaterSectionHeader
                theater={theater}
                active={!stageOverlayOpen && theater.id === owningCommodoreId}
                selectedOverride={!stageOverlayOpen && theater.id === owningCommodoreId}
                lastResponse={commodoreSections.find((section) => section.commodoreId === theater.id)?.lastResponse?.text}
                onReselect={() => reselectActiveCommodore(theater.id)}
                onMarkSelect={() => selectBrowserSpaceForCommodore(theater.id)}
                {...aliasEditingFor(theater.id)}
                showStatusLiveTick={waitingCount > 0}
                hasPersonDecision={personDecisionOwners.has(theater.id)}
                dragging={isTheaterDragging}
                dropTarget={theaterDropBefore}
                dragOffsetY={theaterDragOffsetY}
                onOpenInbox={openTheaterHeaderInbox}
                onContextMenu={(anchor, returnFocus, atCursor, focusFirst) => openTheaterMenu(theater.id, anchor, returnFocus, atCursor, focusFirst)}
                menuTarget={activeContextMenu?.theaterId === theater.id}
                onPointerDragStart={beginTheaterPointerDrag}
              />
              {!compact && sectionExpanded ? (
                <div className="side-bar-commander-list" data-keep-objective-active="">
                  <SidebarCommanderList
                    commodoreId={theater.id}
                    selectedId={selectedCommanderId}
                  />
                </div>
              ) : null}
            </li>
          );
          });
          // 지금 콘솔이 집이든 원격이든 사용자 섹션 머리글을 그 자리에 둔다. 섹션이 없으면 평평한 행이다.
          return bucket.id === undefined ? rows : <CommodoreSidebarSection key={bucket.id ?? "none"} id={bucket.id} controller={sidebarSections} count={bucket.rows.length}
            dropTarget={!!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === bucket.id}>{rows}</CommodoreSidebarSection>;
        })}
        {faces.length === 0 && commodoresLoaded ? <SideBarStarter compact={compact} /> : null}
        </>}
      </ol>
      </div>

      <SideBarResizeHandle onPointerDown={onResizePointerDown} />

      {activeContextMenu && contextMenuFace?.kind === "commodore" ? (
        <TheaterActionsMenu
          sections={sidebarSections}
          theater={{
            id: contextMenuFace.section.commodoreId,
            label: contextMenuFace.section.alias ?? contextMenuFace.section.label,
            createdAt: "",
            lastOpenedAt: "",
            activeAdmiralCount: 0,
            commodore: { id: contextMenuFace.section.commodoreId, ...(contextMenuFace.section.alias ? { alias: contextMenuFace.section.alias } : {}) },
          }}
          anchor={activeContextMenu.anchor}
          atCursor={activeContextMenu.atCursor === true}
          onDeleteCommodore={() => {
            const id = contextMenuFace.section.commodoreId;
            const opener = document.querySelector<HTMLElement>(`[data-theater-id="${CSS.escape(id)}"] .side-bar-theater-activate`);
            setActiveContextMenu(null);
            requestCommodoreDelete(id, opener);
          }}
          onAddTheater={() => openTheaterBrowser(contextMenuFace.section.commodoreId)}
          onEditSettings={() => startAvatarEdit(contextMenuFace.section.commodoreId)}
          onClose={closeActiveContextMenu}
        />
      ) : null}
      {activeContextMenu && contextMenuFace?.kind === "taskforce" ? (
        <TaskforceRowMenu
          id={contextMenuFace.id}
          anchor={activeContextMenu.anchor}
          focusFirst={activeContextMenu.focusFirst}
          returnFocus={activeContextMenu.returnFocus ?? null}
          onClose={closeActiveContextMenu}
        />
      ) : null}
      <DirectoryBrowserModal open={browserOpen} onCancel={cancelTheaterBrowser} onConfirm={confirmTheaterBrowser} />
    </aside>
  );
}

/** 그 사령관에서 사람의 답을 기다리는 Objective 수 — 사령관 카드 요약과 대기 틱은 미확인 도착을 세지 않는다. */
function countAwaitingObjectiveRecords(
  objectiveRecords: readonly ObjectiveRecord[],
  objectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>>,
): number {
  return objectiveRecords.filter((objectiveRecord) =>
    resolveObjectiveActivity(objectiveRecord, objectiveRecordRuntime) === "awaiting").length;
}

function TaskforceUnreadAccessory({ summary }: { readonly summary: Extract<SideBarFace, { kind: "taskforce" }>["row"] }) {
  const count = useTaskforceUnreadCount(summary);
  const tf = taskforceT(useConsoleLocale());
  if (count <= 0) return null;
  return (
    <span className="taskforce-sidebar-unread" data-testid="taskforce-unread-count">
      {tf("taskforce.unreadCount", { count })}
    </span>
  );
}

/** TF 행 — 사령관 행과 같은 카드·드래그·섹션 소속을 쓰고, 내용만 TF 것(멤버 묶음·이름·미리보기·판단 중)을 세운다. 통합 배치에서도 지금 문서의 TF는 이 자리 그대로 둔다. */
function TaskforceFaceRow({ face, selected, dragging, dragOffsetY, dropBefore, dropAfter, menuTarget, clampAlias, onOpen, onMenu, onPointerDragStart }: {
  readonly face: Extract<SideBarFace, { kind: "taskforce" }>;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly dragOffsetY: number;
  readonly dropBefore: boolean;
  readonly dropAfter: boolean;
  readonly menuTarget: boolean;
  readonly clampAlias: ObjectiveRecordsSideBarProps["clampAlias"];
  readonly onOpen: () => void;
  readonly onMenu: (anchor: DOMRect, returnFocus: HTMLElement | null, atCursor: boolean, focusFirst?: boolean) => void;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, theaterId: string) => void;
}) {
  return (
    <li
      key={face.id}
      className={[
        "side-bar-theater-section",
        selected ? "side-bar-theater-section--active" : "",
        dropBefore ? "side-bar-theater-section--drop-before" : "",
        dropAfter ? "side-bar-theater-section--drop-after" : "",
      ].filter(Boolean).join(" ")}
      data-theater-id={face.id}
    >
      <TheaterSectionHeader
        theater={{ id: face.id, label: face.row.name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0 }}
        active={selected}
        lastResponse={previewPlainText(face.row.preview?.text ?? "") || face.row.topic}
        editingAlias={false}
        clampAlias={clampAlias}
        onStartAliasEdit={() => {}}
        onFinishAliasEdit={() => {}}
        showStatusLiveTick={false}
        liveOverride={face.row.judging.length > 0 && !face.row.chainPaused}
        selectedOverride={selected}
        dragging={dragging}
        dropTarget={dropBefore}
        dragOffsetY={dragOffsetY}
        accessory={<TaskforceUnreadAccessory summary={face.row} />}
        onOpenInbox={onOpen}
        onContextMenu={onMenu}
        menuTarget={menuTarget}
        onPointerDragStart={onPointerDragStart}
        avatarOverride={
          <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
            <TaskforceStack members={face.row.members} judging={face.row.judging} />
          </span>
        }
      />
    </li>
  );
}

/** 사령관이 없는 사이드바는 목록이 아니라 시작 화면이다 — 유령 행 하나로 빈 높이를 남기지 않고,
    첫 행동(사령관 만들기)을 이 자리에서 바로 연다. 취역 가이드는 한 번 닫히면 사라지므로 되돌아가는 길도 여기 둔다.
    목록을 읽지 못해 비어 보이는 때는 빈 목록이 아니므로 시작 화면 대신 다시 읽기를 둔다. 머신 관리는 하단 선택기 위 머신 바가 맡는다. */
function SideBarStarter({ compact }: { readonly compact: boolean }) {
  const t = useT();
  const searchShortcut = useSearchShortcutLabel();
  const server = useManagedServer(useOptionalActiveServerStore());
  const listFailed = useCommodoreListFailed();
  if (!server.canCreate) return <li className="side-console-note">{t(server.statusLabel)}</li>;
  if (listFailed) return (
    <li className="side-console-note side-bar-list-failed" data-testid="side-bar-list-failed">
      <p>{t("sidebar.commodore.listFailed")}</p>
      <div className="unified-machine-notice-actions">
        <button type="button" className="side-console-cert" onClick={() => { void refreshCommodoreList(); }}>{t("common.retry")}</button>
      </div>
    </li>
  );
  return (
    <li className="side-bar-starter" data-testid="side-bar-starter">
      {!compact ? <>
        <span className="side-bar-starter-eyebrow">{t("sidebar.starter.eyebrow")}</span>
        <h2 className="side-bar-starter-title">{t("sidebar.starter.title")}</h2>
        <p className="side-bar-starter-body">{t("sidebar.starter.body")}</p>
      </> : null}
      <button
        type="button"
        className={`side-bar-starter-primary${compact ? " conversation-round" : ""}`}
        aria-label={compact ? t("sidebar.commodore.createTitle") : undefined}
        title={compact ? t("sidebar.commodore.createTitle") : undefined}
        onClick={requestCommodoreCreate}
      >
        {compact ? <PlusIcon /> : t("sidebar.commodore.createTitle")}
      </button>
      {!compact ? <>
        <button type="button" className="side-bar-starter-secondary" onClick={openOnboarding}>
          {t("sidebar.starter.reopenGuide")}
        </button>
        <p className="side-bar-starter-hints">
          <kbd>{searchShortcut}</kbd> {t("sidebar.starter.hintSearch")}
        </p>
      </> : null}
    </li>
  );
}

function TheaterActionsMenu({ sections, theater, anchor, atCursor = false, onDeleteCommodore, onAddTheater, onEditSettings, onClose }: TheaterActionsMenuProps) {
  const t = useT();
  const tf = taskforceT(useConsoleLocale());
  const layerId = usePopupLayerId();
  const popup = usePopupLayer();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const anchorElementRef = useRef<Element | null>(null);
  // 사이드바 하단 행에서 anchor.bottom+6 고정 배치가 뷰포트 아래로 밀리면 스크롤로 닫혀
  // Forget/New group에 도달할 수 없다(Codex P2) — 실측 크기로 상단을 클램프한다. 커서 자리 메뉴는 아래가 모자라면
  // 커서 위로 뒤집고, 좁은 창의 오른쪽 끝 우클릭이 메뉴를 창 밖으로 밀지 않게 왼쪽도 클램프한다.
  const [menuPosition, setMenuPosition] = useState(() => ({ left: anchor.left, top: atCursor ? anchor.top : anchor.bottom + 6 }));

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const win = getOwnerWindow(menu) ?? window;
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(menu);
    const rect = menu?.getBoundingClientRect();
    const height = rect?.height ?? 0;
    const width = rect?.width ?? 0;
    const maxTop = area.bottom - height - 8;
    const below = atCursor ? anchor.top : anchor.bottom + 6;
    const winTop = atCursor && below > maxTop ? anchor.top - height : below;
    setMenuPosition({
      left: Math.max(area.left + 8, Math.min(anchor.left, area.right - width - 8)) - origin.x,
      top: Math.max(area.top + 8, Math.min(winTop, maxTop)) - origin.y,
    });
  }, [anchor, atCursor]);

  useEffect(() => {
    // 앵커 자리의 주인은 열린 뒤 한 번만 짚는다 — 오버레이가 덮은 뒤라 오버레이는 건너뛴다.
    anchorElementRef.current = anchorElementAt(anchor, menuRef.current?.parentElement, popup?.screenDocument ?? document);
  }, [anchor, popup]);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: menuRef,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    dismissOnBlur: true,
    dismissOnResize: true,
    dismissOnScroll: (event) => scrollMovesAnchor(event, anchor, anchorElementRef.current, menuRef.current),
    outsidePolicy: "cascade",
    onDismiss: () => onClose(),
  });

  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div className="group-context-menu-overlay" role="presentation" onPointerDown={(event) => event.stopPropagation()}>
        <div
          ref={menuRef}
          className="theater-menu side-bar-theater-menu"
          role="menu"
          aria-label={t("sidebar.theater.actionsMenuAria", { theater: theater.commodore?.alias ?? theater.label })}
          style={{
            position: "fixed",
            left: menuPosition.left,
            top: menuPosition.top,
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <CommodoreSectionMoveMenu rowId={theater.id} controller={sections} onClose={onClose} />
          <div className="theater-menu-divider" aria-hidden="true" />
          {/* 사령관 설정 — 행의 아바타 자리에 아바타 편집기를 연다. 이름은 F2·이름 더블클릭으로 바꾼다. */}
          <button type="button" role="menuitem" className="theater-menu-item theater-menu-settings" onClick={onEditSettings}>
            <span className="theater-menu-check" aria-hidden="true"><PencilIcon /></span>
            <span className="theater-menu-label">{t("sidebar.commodore.settings")}</span>
          </button>
          <div className="theater-menu-divider" aria-hidden="true" />
          <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); requestTaskforceCreate(theater.id); }}>
            <span className="theater-menu-check" aria-hidden="true"><TaskforceIcon /></span>
            <span className="theater-menu-label">{tf("taskforce.fromCommodore")}</span>
          </button>
          <button type="button" role="menuitem" className="theater-menu-item" onClick={onAddTheater}>
            <span className="theater-menu-check" aria-hidden="true"><FolderIcon /></span>
            <span className="theater-menu-label">{t("sidebar.commodore.addTheater")}</span>
          </button>
          <TheaterContributionMenuItems theater={theater} onClose={onClose} />
          {onDeleteCommodore ? (
            <>
              <div className="theater-menu-divider" aria-hidden="true" />
              <button
                type="button"
                role="menuitem"
                className="theater-menu-item theater-menu-forget"
                onClick={onDeleteCommodore}
              >
                <span className="theater-menu-check" aria-hidden="true"><TrashIcon /></span>
                <span className="theater-menu-label">{t("sidebar.commodore.delete")}</span>
              </button>
            </>
          ) : null}
        </div>
      </div>
    </PopupPortal>
  );
}

function autoScrollSideBar(clientY: number, chipsElement: HTMLOListElement | null): void {
  if (!chipsElement) return;
  const rect = chipsElement.getBoundingClientRect();
  if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop -= AUTO_SCROLL_STEP_PX;
  } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop += AUTO_SCROLL_STEP_PX;
  }
}

