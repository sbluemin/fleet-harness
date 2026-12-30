import { desktopSeatProps, useCommodoreRecall, useOutCommodores } from "./commodore-desktop.js";
import { useSidebarOrder } from "./sidebar-state.js";
import { saveSidebarOrder, sectionedRows } from "./sidebar-commands.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { PlusIcon } from "./sidebar-menu-icons.js";
import { SidebarRowMenu, type SidebarRowActions } from "./sidebar-row-menu.js";
import { MachineScope, useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { useFleetLead, useFleetMachines } from "../../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/** 사령관·TF 한 줄 — 서버가 내린 전체 순서(order)로 섞어 세운다. 행 id는 두 종류의 UUID를 함께 든다. */
type SideBarFace =
  | { readonly kind: "commodore"; readonly id: string; readonly section: SidebarCommodore }
  | { readonly kind: "taskforce"; readonly id: string; readonly row: TaskforceSummary };
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { usePopupLayer } from "@fleet-console/ui/popup-layer";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { TASKFORCE_SURFACE_ID, openTaskforce } from "../../../commodore/client/taskforce/taskforce.js";
import { loadTaskforce, readTaskforce, useTaskforces } from "../../../commodore/client/taskforce/state.js";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { useSearchShortcutLabel } from "../../../../core/client/src/integration/shortcuts.js";
import { DirectoryBrowserModal } from "../../../../core/client/src/chrome/components/directory-browser-modal.js";
import { useChromeState, useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { captureElementScrollSnapshot, getServerScrollMemory, restoreElementScrollSnapshot, type ScrollSnapshot } from "../../../../core/client/src/runtime/scroll-memory.js";
import { isCommodoreConversationActive, isCommodoreConversationOpen, openCommodoreConversation } from "../../../commodore/client/commodore-conversation.js";
import { requestCommodoreCreate } from "../../../commodore/client/commodore-create-modal.js";
import { refreshCommodoreList, serverOfCommodore, setZoneCommodore, useCommodoreListFailed, useCommodoreListLoaded, useSidebarCommodores, type SidebarCommodore } from "../../../commodore/client/commodore-list.js";
import { setCommodoreAlias } from "../../../../core/client/src/integration/api.js";
import { consumeSideBarAddTheater, getServerConsoleState, openOnboarding, subscribeServerConsoleState } from "../../../../core/client/src/integration/store.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { resolveTheaterInboxAddress } from "../../../commodore/client/theaters/theater-contributions.js";
import { openTheaterInbox } from "../../../commodore/client/theaters/theater-inbox/store.js";
import { ApprovalSidebarEntry } from "../../../execution/client/approval/panel.js";
import { commodoreSectionDropFromPoint, type CommodoreSectionDrop, reorderTheaterIds, theaterDropIndexFromPoint } from "./objective-records-side-bar-hit-test.js";
import { SidebarSection, CommodoreSectionMoveMenu, useCommodoreSidebarSections } from "./commodore-sidebar-sections.js";
import { SidebarCommodoreHeader, SidebarTaskforceHeader, type SidebarHeaderFrame, type SidebarRowNavigation } from "./sidebar-headers.js";
import { UnifiedSidebarList } from "./unified-sidebar-sections.js";
import { useUnifiedSidebar } from "./unified-sidebar.js";
import { FleetSwitcher } from "./fleet-switcher.js";
import { restoreContextMenuFocus } from "@fleet-console/ui/context-menu-keyboard";
import { useAvatarClaims } from "../../../commodore/client/avatars/avatars.js";
import { useConversationSubject } from "../conversation/conversation-slots.js";
import { useConversationSurface } from "../conversation/conversation-surface-store.js";
import { useDeviceDisplaySettingsStore } from "../../../settings/client/global-settings-store.js";
import { COMMODORE_SURFACE_ID } from "../../../commodore/client/commodore-conversation-nav.js";
import { isCurrentObjectivePanelDrawerLayout, isObjectivePanelVisible, useObjectivePanelState } from "../../../commodore/client/commodore-objective-panel-store.js";
import { SidebarCommanderList } from "../../../objectives/client/commanders/commander-sidebar-list.js";
import { openCommanderConversation } from "../../../objectives/client/commanders/commander-navigation.js";
import { createSidebarContextNavigator } from "./sidebar-context-navigator.js";
import { ensureCommanderExpanded, noteCommanderNavigated, reselectCommander, useCommanderExpanded } from "./commander-expansion.js";
import { closeStageView, useActiveStageViewId } from "../conversation/stage-view-store.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { useSideBarState } from "./objective-records-side-bar-store.js";
import { SideBarResizeHandle, useSideBarResize } from "./side-bar-resize.js";
import type { TheaterAliasEditing, TheaterAvatarEditing } from "../../../commodore/client/theaters/theater-section-header.js";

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
  /** 사령관 별칭 지정 — null 은 해제다. */
  readonly clampAlias: (value: string) => string;
  readonly onAddTheater: (commodoreId: string, path: string, server: ServerStore | null) => Promise<void>;
}

/** 함대에서 지금 연 목표와 그 주인. 열린 대화는 하나라 머신 가운데 많아야 하나가 가진다. */
function useOpenObjective(): { readonly objectiveId: string; readonly commodoreId: string | null } | null {
  const machines = useFleetMachines();
  const on = useCallback((listener: () => void) => {
    const offs = machines.map((server) => subscribeServerConsoleState(server, listener));
    return () => { for (const off of offs) off(); };
  }, [machines]);
  const read = useCallback(() => {
    for (const server of machines) {
      const { activeObjectiveId: id, objectiveRecords } = getServerConsoleState(server);
      if (id !== null) return JSON.stringify([id, objectiveRecords.find((record) => record.id === id)?.commodoreId ?? null]);
    }
    return null;
  }, [machines]);
  const open = useSyncExternalStore(on, read, read);
  return useMemo(() => {
    if (open === null) return null;
    const [objectiveId, commodoreId] = JSON.parse(open) as [string, string | null];
    return { objectiveId, commodoreId };
  }, [open]);
}

/** 처음 보이는 사령관과 목표의 얼굴을 그 머신에서 묶음째 뽑아 저장한다. */
function AvatarClaims() {
  useAvatarClaims();
  return null;
}

interface ActiveContextMenu {
  readonly theaterId: string;
  readonly anchor: DOMRect;
  readonly returnFocus?: HTMLElement | null;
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

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 34;
const AUTO_SCROLL_STEP_PX = 18;

export function ObjectiveRecordsSideBar({
  clampAlias,
  onAddTheater,
  widthCap,
  topStripTrailing,
  navTrailing,
}: ObjectiveRecordsSideBarProps) {
  const t = useT();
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
  // 목록 하나로 그리는 화면의 머신. 함대의 대표다.
  const machine = useMachine();
  const machines = useFleetMachines();
  const machineManaged = useManagedServer(machine);
  // Desktop 다중 서버 길이 통합 배치를 활성화하면 서버 머리글 없이 한 벌로 그린다. 브라우저는 아래 로컬 경로 그대로다.
  const unifiedReady = unified.active && unified.layout !== null;
  const sidebarSectionsRef = useRef(sidebarSections);
  const machineRef = useRef(machine);
  const { objectiveRecords, objectiveRecordsHydrated } = useConsoleState();
  const { pendingSideBarAddTheater } = useChromeState();
  const openObjective = useOpenObjective();
  const [drag, setDrag] = useState<TheaterDragState | null>(null);
  const dragRef = useRef<TheaterDragState | null>(null);
  const orderedTheaterIdsRef = useRef<string[]>([]);
  const [activeContextMenu, setActiveContextMenu] = useState<ActiveContextMenu | null>(null);
  const [browser, setBrowser] = useState<{ readonly commodoreId: string; readonly server: ServerStore | null } | null>(null);
  const [addFailure, setAddFailure] = useState<string | null>(null);
  const [aliasEditingTheaterId, setAliasEditingTheaterId] = useState<string | null>(null);
  const [avatarEditing, setAvatarEditing] = useState<{ readonly server: ServerStore | null; readonly commodoreId: string; readonly request: number } | null>(null);
  const [aliasError, setAliasError] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [pendingOrder, setPendingOrder] = useState<readonly string[] | null>(null);
  const { resizing, snapping, onPointerDown: onResizePointerDown } = useSideBarResize();
  const surfaceOwner = typeof surface?.params.commodoreId === "string" ? surface.params.commodoreId : null;
  const selectedTaskforceId = surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof surface.params.taskforceId === "string" ? surface.params.taskforceId : null;
  const subjectOwner = useConversationSubject()?.commodoreId ?? null;
  const objectiveOwner = openObjective?.commodoreId ?? null;
  // 활성 Objective 만으로 목록을 매달면, 목록을 누르는 pointerdown 이 그 활성을 푸는 순간 목록이 사라졌다가 되살아난다.
  const owningCommodoreId = selectedTaskforceId
    ? null
    : (surface ? surfaceOwner ?? subjectOwner : subjectOwner ?? objectiveOwner);
  // 사령관을 옮길 때마다(활성 소유자가 바뀔 때마다) 펼침 묶음이 정해진다 — 헤더를 누른 이동뿐 아니라 팔레트·링크 이동도 같다.
  // 그리기 전에 반영해 옮긴 사령관의 목록이 접힌 채 한 프레임 비치지 않게 한다.
  useLayoutEffect(() => {
    if (owningCommodoreId !== null) noteCommanderNavigated(owningCommodoreId, serverOfCommodore(owningCommodoreId));
  }, [owningCommodoreId]);
  const registry = useFeatureRegistry();
  const screenContext = useSyncExternalStore(
    registry.theWorld.subscribeActive,
    registry.theWorld.getContext,
    registry.theWorld.getContext,
  );
  const activeStageViewId = useActiveStageViewId();
  const stageOverlayOpen = activeStageViewId !== null && registry.stageViews.some((view) => view.id === activeStageViewId);
  const panel = useObjectivePanelState(surfaceOwner);
  const selectedObjectiveFor = (owner: string) => {
    if (stageOverlayOpen) return null;
    if (surface?.surfaceId === COMMODORE_SURFACE_ID) {
      return owner === surfaceOwner && panel.expandedObjectiveId && isObjectivePanelVisible(owner, true, isCurrentObjectivePanelDrawerLayout())
        ? panel.expandedObjectiveId : null;
    }
    if (typeof surface?.params.objectiveId === "string" && surfaceOwner === owner) return surface.params.objectiveId;
    return objectiveOwner === owner ? openObjective?.objectiveId ?? null : null;
  };

  // 사이드바 행은 사령관과 TF 한 목록이다 — 서버가 내린 전체 순서(order)로 섞어 세운다.
  // 순위에 없는 행(저장 전 새 행)은 뒤에 붙는다. TF 미리보기가 비었으면 원장을 읽어 채운다.
  const commodoreSections = useSidebarCommodores(objectiveRecords, t("sidebar.commodore.fallback"));
  const commodoresLoaded = useCommodoreListLoaded();
  const tfSummaries = useTaskforces();
  const sidebarOrder = useSidebarOrder();
  useEffect(() => {
    for (const row of tfSummaries) {
      const snapshot = readTaskforce(row.id, machine);
      if (!snapshot.loaded && !snapshot.error && row.preview && (!row.preview.text.trim() || row.preview.speaker.kind === "system" && row.preview.speaker.code !== "created")) void loadTaskforce(row.id, false, machine);
    }
  }, [tfSummaries, machine]);
  // 함대별 사이드바 스크롤 기억(`core:scroll-memory`, 메모리 전용). 목록은 함대의 것이라 같은 함대의 다른 머신으로 옮길 때는 그대로 두고,
  // 다른 함대에서 돌아올 때 보던 자리를 복원한다.
  const fleetLead = useFleetLead();
  const sidebarScrollBindingRef = useRef<string | null>(null);
  const pendingSidebarScrollRef = useRef<ScrollSnapshot | null>(null);
  const sidebarReady = commodoresLoaded && objectiveRecordsHydrated;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (fleetLead && sidebarScrollBindingRef.current !== fleetLead.id) {
      sidebarScrollBindingRef.current = fleetLead.id;
      const saved = getServerScrollMemory(fleetLead).read("sidebar:wide");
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
  }, [fleetLead, sidebarReady, commodoreSections.length, tfSummaries.length, expandedCommanders]);
  useEffect(() => {
    const list = listRef.current;
    if (!list || !fleetLead) return;
    const memory = getServerScrollMemory(fleetLead);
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
  }, [fleetLead]);
  const faces = useMemo((): readonly SideBarFace[] => {
    const order = pendingOrder ?? sidebarOrder;
    const rank = (id: string) => { const index = order.indexOf(id); return index === -1 ? order.length : index; };
    return [
      ...commodoreSections.map((section): SideBarFace => ({ kind: "commodore", id: section.commodoreId, section })),
      ...tfSummaries.map((row): SideBarFace => ({ kind: "taskforce", id: row.id, row })),
    ].sort((left, right) => rank(left.id) - rank(right.id));
  }, [commodoreSections, tfSummaries, pendingOrder, sidebarOrder]);
  const hasSections = sidebarSections.layout.sections.length > 0;
  const sidebarBuckets = sectionedRows(sidebarSections.layout, faces, (face) => face.id);
  const contextMenuFace: SideBarFace | null = activeContextMenu
    ? faces.find((face) => face.id === activeContextMenu.theaterId) ?? null
    : null;

  // window 이벤트 핸들러에서 commit 시점 최신값을 읽기 위해 매 렌더 ref를 동기화한다.
  useEffect(() => {
    orderedTheaterIdsRef.current = faces.map((face) => face.id);
    sidebarSectionsRef.current = sidebarSections;
    machineRef.current = machine;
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
      void saveSidebarOrder(nextTheaterIds, machineRef.current).then(() => { setPendingOrder(null); }).catch(() => {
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
  const openTheaterMenu = (theaterId: string, anchor: DOMRect, returnFocus: HTMLElement | null, focusFirst = false) => {
    if (dragRef.current && !dragRef.current.dragging) updateDrag(null);
    setActiveContextMenu({ theaterId, anchor, returnFocus, focusFirst });
  };

  /** 폴더 목록과 등록은 그 사령관이 사는 머신에 묻는다. */
  const openTheaterBrowser = (commodoreId: string, server: ServerStore | null) => {
    setActiveContextMenu(null);
    setAddFailure(null);
    setBrowser({ commodoreId, server });
  };

  const confirmTheaterBrowser = (path: string) => {
    setBrowser(null);
    if (!browser) return;
    void onAddTheater(browser.commodoreId, path, browser.server).catch((error: unknown) => {
      setAddFailure(error instanceof Error ? error.message : String(error));
    });
  };

  const popup = usePopupLayer();
  const closeActiveContextMenu = useCallback(() => {
    const returnFocus = activeContextMenu?.returnFocus ?? null;
    setActiveContextMenu(null);
    restoreContextMenuFocus(returnFocus, popup?.getPopupDocument() ?? null, popup?.screenDocument ?? document);
  }, [activeContextMenu, popup]);

  const reselectCommodoreInConsole = (commodoreId: string) => {
    if (stageOverlayOpen) return;
    if (commodoreId !== owningCommodoreId) return;
    if (hideSidebarCommanders) return;
    if (isCommodoreConversationActive() && !isCommodoreConversationOpen(commodoreId)) {
      ensureCommanderExpanded(commodoreId, serverOfCommodore(commodoreId));
      return;
    }
    reselectCommander(commodoreId, serverOfCommodore(commodoreId));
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
    openTaskforceInConsole: (id) => {
      openTaskforce(id);
    },
    syncTaskforceInWorld: (taskforceId) => openTaskforce(taskforceId, { focusComposer: false }),
    closeStageView,
  });

  // 사령관 머리 — 현재 화면 컨텍스트("console" vs "world")에 따라 일반 콘솔 대화 또는 인월드 점프로 분배한다.
  const openCommodore = (commodoreId: string, returnFocus: HTMLElement | null) => {
    setActiveContextMenu(null);
    const wasOverlayOpen = stageOverlayOpen;
    closeStageView();
    sidebarNav.openCommodore(commodoreId, returnFocus, wasOverlayOpen);
  };

  // "Theater 추가" 요청 소비(팔레트) — 그 사령관의 폴더 브라우저를 연다.
  useEffect(() => {
    const commodoreId = pendingSideBarAddTheater;
    if (!commodoreId) return;
    consumeSideBarAddTheater();
    openTheaterBrowser(commodoreId, serverOfCommodore(commodoreId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSideBarAddTheater]);

  const startAliasEdit = (theaterId: string) => {
    setActiveContextMenu(null);
    setAvatarEditing(null);
    setAliasEditingTheaterId(theaterId);
  };
  // 「사령관 설정」 — 이름은 F2·이름 더블클릭이 맡고, 메뉴는 우측 패널 머리와 같은 아바타 편집기를 행의 아바타 자리에 연다.
  const startAvatarEdit = (commodoreId: string, server: ServerStore | null) => {
    setActiveContextMenu(null);
    setAliasEditingTheaterId(null);
    setAvatarEditing((current) => ({ server, commodoreId, request: (current?.request ?? 0) + 1 }));
  };
  const avatarEditingFor = (server: ServerStore | null, commodoreId: string): TheaterAvatarEditing => {
    const editing = (current: typeof avatarEditing) => current?.server === server && current?.commodoreId === commodoreId;
    return {
      editingAvatar: editing(avatarEditing),
      avatarEditRequest: avatarEditing?.request ?? 0,
      onFinishAvatarEdit: () => setAvatarEditing((current) => (editing(current) ? null : current)),
    };
  };
  const rowActions: SidebarRowActions = {
    onEditSettings: ({ id, server }) => startAvatarEdit(id, server),
    onAddTheater: ({ id, server }) => openTheaterBrowser(id, server),
  };
  const finishAliasEdit = (server: ServerStore | null, theaterId: string, alias: string | null | undefined) => {
    setAliasEditingTheaterId((current) => (current === theaterId ? null : current));
    if (alias !== undefined) {
      setAliasError(null);
      void setCommodoreAlias(theaterId, alias, undefined, server).then(() => refreshCommodoreList(server)).catch(() => setAliasError(t("sidebar.commodore.aliasFailed")));
    }
  };
  const aliasEditingFor = (server: ServerStore | null, theaterId: string): TheaterAliasEditing => ({
    clampAlias,
    editingAlias: aliasEditingTheaterId === theaterId,
    onStartAliasEdit: startAliasEdit,
    onFinishAliasEdit: (id, alias) => finishAliasEdit(server, id, alias),
  });

  const outCommodores = useOutCommodores();
  useCommodoreRecall();
  const nav: SidebarRowNavigation = {
    currentId: stageOverlayOpen ? null : selectedTaskforceId ? `taskforce:${selectedTaskforceId}` : owningCommodoreId,
    onOpenCommodore: openCommodore,
    onReselectCommodore: sidebarNav.reselectCommodore,
    onOpenTaskforce: sidebarNav.openTaskforce,
    selectedObjective: selectedObjectiveFor,
    aliasEditingFor,
    avatarEditingFor,
  };

  const topEntries: ReactNode[] = [];
  const lastTopEntries: ReactNode[] = [];
  for (const { id, placement, render: Render } of registry.sidebarTopEntries) {
    const entries = placement === "last" ? lastTopEntries : topEntries;
    entries.push(<FeatureErrorBoundary key={id} fallback={null}><Render compact={compact} /></FeatureErrorBoundary>);
  }

  const sidebar = (
    <aside
      className={`objective-records-side-bar${compact ? " is-compact" : ""}`}
      data-testid="admiral-commodore-sidebar"
      data-screen-context={screenContext}
      data-resizing={resizing ? "true" : undefined}
      data-snapping={snapping ? "true" : undefined}
      style={{ "--side-bar-width": `${width}px` } as CSSProperties}
    >
      {machines.map((server) => <MachineScope key={server.id} machine={server}><AvatarClaims /></MachineScope>)}
      <div className="side-bar-top-strip is-compact">
        <span className="side-bar-top-strip-spacer" aria-hidden="true" />
        {compact ? <FleetSwitcher compact /> : null}
        {topStripTrailing}
      </div>
      {compact ? null : <FleetSwitcher compact={false} />}

      <div className={`side-bar-nav-wrap${compact ? " is-compact" : ""}`}>
        <ApprovalSidebarEntry compact={compact} />
        {topEntries}
        {lastTopEntries}
        {navTrailing}
      </div>


      <div className="side-bar-wide">
      {addFailure ? <p className="side-bar-theater-error" role="alert">{addFailure}</p> : null}
      {aliasError ? <p className="side-bar-theater-error" role="alert">{aliasError}</p> : null}
      {orderError ? <p className="side-bar-theater-error" role="alert">{orderError}</p> : null}
      {sidebarSections.error ? <p className="side-bar-theater-error" role="alert">{t("sidebar.commodoreSection.error")}</p> : null}
      <ol className="objective-records-side-bar-chips" ref={listRef} aria-label={t("sidebar.list.aria")}>
        {unifiedReady ? <>
          <UnifiedSidebarList list={() => listRef.current} unified={unified} nav={nav} rowActions={rowActions} />
          {unified.rows.length === 0 && faces.length === 0 && commodoresLoaded && machineManaged.canCreate ? <SideBarStarter compact={compact} /> : null}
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
          const frame: SidebarHeaderFrame = {
            dragging: isTheaterDragging, dropTarget: theaterDropBefore, dragOffsetY: theaterDragOffsetY,
            menuTarget: activeContextMenu?.theaterId === face.id,
            onMenu: (anchor, returnFocus, focusFirst) => openTheaterMenu(face.id, anchor, returnFocus, focusFirst),
            onPointerDragStart: beginTheaterPointerDrag,
          };
          const current = nav.currentId === (face.kind === "taskforce" ? `taskforce:${face.id}` : face.id);
          // 펼침 묶음은 사령관을 옮길 때 정해진다. 아바타만 서는 좁은 열이나 지휘관 숨김 설정에서는 목록을 두지 않는다.
          const listed = face.kind === "commodore" && !compact && !hideSidebarCommanders && expandedCommanders.has(face.id);
          return (
            <li
              key={face.id}
              className={[
                "side-bar-theater-section",
                current ? "side-bar-theater-section--active" : "",
                theaterDropBefore ? "side-bar-theater-section--drop-before" : "",
                theaterDropAfter ? "side-bar-theater-section--drop-after" : "",
              ].filter(Boolean).join(" ")}
              data-theater-id={face.id}
              {...(face.kind === "commodore" ? desktopSeatProps(outCommodores, machine?.id ?? null, face.id) : {})}
            >
              {face.kind === "taskforce"
                ? <SidebarTaskforceHeader taskforce={face.row} frame={frame} nav={nav} />
                : <SidebarCommodoreHeader commodore={face.section} frame={frame} nav={nav} />}
              {listed ? (
                <div className="side-bar-commander-list" data-keep-objective-active="">
                  <SidebarCommanderList commodoreId={face.id} selectedId={selectedObjectiveFor(face.id)} />
                </div>
              ) : null}
            </li>
          );
          });
          // 지금 콘솔이 집이든 원격이든 사용자 섹션 머리글을 그 자리에 둔다. 섹션이 없으면 평평한 행이다.
          return bucket.id === undefined ? rows : <SidebarSection key={bucket.id ?? "none"} id={bucket.id} controller={sidebarSections} count={bucket.rows.length}
            dropTarget={!!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === bucket.id}>{rows}</SidebarSection>;
        })}
        {faces.length === 0 && commodoresLoaded ? <SideBarStarter compact={compact} /> : null}
        </>}
      </ol>
      </div>

      <SideBarResizeHandle onPointerDown={onResizePointerDown} />

      {activeContextMenu && contextMenuFace ? (
        <SidebarRowMenu
          target={{
            kind: contextMenuFace.kind,
            id: contextMenuFace.id,
            name: contextMenuFace.kind === "commodore" ? contextMenuFace.section.alias ?? contextMenuFace.section.label : contextMenuFace.row.name,
            server: machine,
          }}
          actions={rowActions}
          placement={<CommodoreSectionMoveMenu rowId={contextMenuFace.id} controller={sidebarSections} onClose={closeActiveContextMenu} />}
          anchor={activeContextMenu.anchor}
          focusFirst={activeContextMenu.focusFirst}
          opener={activeContextMenu.returnFocus ?? null}
          onClose={closeActiveContextMenu}
        />
      ) : null}
      <MachineScope machine={browser?.server ?? null}>
        <DirectoryBrowserModal open={browser !== null} onCancel={() => setBrowser(null)} onConfirm={confirmTheaterBrowser} />
      </MachineScope>
    </aside>
  );
  return sidebar;
}

/** 사령관이 없는 사이드바는 목록이 아니라 시작 화면이다 — 유령 행 하나로 빈 높이를 남기지 않고,
    첫 행동(사령관 만들기)을 이 자리에서 바로 연다. 취역 가이드는 한 번 닫히면 사라지므로 되돌아가는 길도 여기 둔다.
    목록을 읽지 못해 비어 보이는 때는 빈 목록이 아니므로 시작 화면 대신 다시 읽기를 둔다. 머신 관리는 하단 선택기 위 머신 바가 맡는다. */
function SideBarStarter({ compact }: { readonly compact: boolean }) {
  const t = useT();
  const searchShortcut = useSearchShortcutLabel();
  const machine = useMachine();
  const server = useManagedServer(machine);
  const listFailed = useCommodoreListFailed();
  if (!server.canCreate) return <li className="side-console-note">{t(server.statusLabel)}</li>;
  if (listFailed) return (
    <li className="side-console-note side-bar-list-failed" data-testid="side-bar-list-failed">
      <p>{t("sidebar.commodore.listFailed")}</p>
      <div className="unified-machine-notice-actions">
        <button type="button" className="side-console-cert" onClick={() => { void refreshCommodoreList(machine); }}>{t("common.retry")}</button>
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
        aria-label={compact ? t("sidebar.starter.name") : undefined}
        title={compact ? t("sidebar.starter.name") : undefined}
        onClick={() => requestCommodoreCreate()}
      >
        {compact ? <PlusIcon /> : t("sidebar.starter.name")}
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

function autoScrollSideBar(clientY: number, chipsElement: HTMLOListElement | null): void {
  if (!chipsElement) return;
  const rect = chipsElement.getBoundingClientRect();
  if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop -= AUTO_SCROLL_STEP_PX;
  } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop += AUTO_SCROLL_STEP_PX;
  }
}

