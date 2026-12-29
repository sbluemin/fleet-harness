import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronGlyph, ConfirmDialog } from "@fleet-console/ui/react";
import { ConsoleManagementSurface } from "../../../../core/client/src/chrome/components/console-management-surface.js";
import { useUpdateProgress } from "../../../updates/client/update-progress-store.js";
import type {
  UnifiedSidebarCommand,
  UnifiedSidebarRef,
  UnifiedSidebarRow,
} from "@fleet-console/protocol/desktop/console-section";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import {
  useOptionalActiveServerStore,
  useOptionalScreenRuntime,
  useOptionalScreenSlots,
  useOptionalServerStores,
  useSlotValue,
} from "../../../../core/client/src/runtime/screen-context.js";
import {
  openAddServerModal,
  requestServerJump,
  serverStatusMessageKey,
} from "../../../../core/client/src/runtime/server-navigation.js";
import { refreshServerAttentionRoster, useServerAttention } from "../../../../core/client/src/runtime/server-attention.js";
import { isManagedTransitioningState, managedActionLabel, useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { useFleets } from "../../../../core/client/src/runtime/fleets.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { IDENTITY_TONES } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { useCommodoreEffectiveHat } from "../../../the-world/client/world-store.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { useDeviceDisplaySettingsStore } from "../../../settings/client/global-settings-store.js";
import { dispatchSidebarObjectiveSelection } from "./sidebar-context-navigator.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { useSideBarContentCompact } from "./objective-records-side-bar-store.js";
import { useLongPress } from "../long-press.js";
import { SidebarCommanderList } from "../commander-tab/commander-sidebar-list.js";
import { isActiveSidebarRow, useCommanderRows } from "../commander-tab/commander-rows.js";
import { useCommodoreFaceFacts } from "../../../commodore/client/commodore-header.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../execution/client/objective-marks.js";
import { useLocalTodayIso } from "../../../objectives/client/local-date.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { RosterScope, legacyRosterRow, liveSignature, rosterEntry, rosterHeader, rosterSignature, useRosterHandover } from "./console-roster.js";
import { useCommanderExpanded } from "./commander-expansion.js";
import { readConsoleRosterBoard, readConsoleRosterTaskforces } from "@fleet-console/protocol/desktop/console-section";
import { CommodoreSectionMoveMenu, CompactSectionRule, MenuItem, SectionMenu, SectionNameInput } from "./commodore-sidebar-sections.js";
import { PlusIcon, TrashIcon, PencilIcon } from "./sidebar-menu-icons.js";
import { commodoreSectionDropFromPoint, theaterDropIndexFromPoint, type CommodoreSectionDrop } from "./objective-records-side-bar-hit-test.js";
import type { UnifiedSidebarController } from "./unified-sidebar.js";
import type { SidebarCommodore } from "../../../commodore/client/commodore-list.js";
import "./commodore-sidebar-sections.css";
import "../../../remote-access/client/console-sections.css";

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 34;
const AUTO_SCROLL_STEP_PX = 18;

/** 드래그 중에 목록 끝자리에 다가가면 목록을 밀어 준다 — 로컬 끌기와 같은 간격·폭이다. */
function autoScrollUnifiedSideBar(clientY: number, chipsElement: HTMLElement | null): void {
  if (!chipsElement) return;
  const rect = chipsElement.getBoundingClientRect();
  if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop -= AUTO_SCROLL_STEP_PX;
  } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop += AUTO_SCROLL_STEP_PX;
  }
}

/** 통합 배치 행 키 — 배치 명령의 ref와 같은 두 id를 잇는다. data-theater-id에도 이 값을 둔다. */
export function unifiedRowKey(ref: UnifiedSidebarRef): string {
  return `${ref.consoleId}\n${ref.commodoreId}`;
}

function parseUnifiedRowKey(key: string): UnifiedSidebarRef | null {
  const index = key.indexOf("\n");
  if (index <= 0 || index === key.length - 1) return null;
  return { consoleId: key.slice(0, index), commodoreId: key.slice(index + 1) };
}

/** 머신 칩의 색 — 같은 보는 컴퓨터에서는 같은 머신이 늘 같은 톤으로 선다. 테마를 아는 기존 토큰만 쓴다. */
export function unifiedMachineTone(consoleId: string): string {
  let hash = 0;
  for (let index = 0; index < consoleId.length; index += 1) hash = (hash * 31 + consoleId.charCodeAt(index)) | 0;
  return IDENTITY_TONES[Math.abs(hash) % IDENTITY_TONES.length]!;
}

interface UnifiedDragState {
  readonly sourceKey: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly currentY: number;
  readonly dragging: boolean;
  readonly dropIndex: number;
  readonly sectionDrop: CommodoreSectionDrop | null;
}

/**
 * 서 있는 콘솔 행에만 붙는 기존 사령관 동작과 화면의 상태. 항목과 조건은 비통합 분기의 TheaterActionsMenu와 같고,
 * 자리만 통합 행의 ⋯ 메뉴(통합 이동·새 섹션 아래)와 행 머리(별칭 입력)다. 다른 머신 행에는 주지 않는다.
 */
export interface UnifiedStandingMenu {
  readonly renderItems: (row: UnifiedSidebarRow, onClose: () => void, opener: HTMLElement | null) => ReactNode;
  /** 배치는 통합 스토어가, 현재 Console의 얼굴·목록·상호작용은 원래 라이브 렌더러가 소유한다. */
  readonly renderHeader: (row: UnifiedSidebarRow, frame: UnifiedStandingFrame) => ReactNode;
  /** 지금 대화가 가리키는 지휘관. */
  readonly selectedObjective: (row: UnifiedSidebarRow) => string | null;
  /** 화면이 읽어 둔 태스크포스의 마지막 순번. 아직 없으면 null. */
  readonly taskforceSeq: (row: UnifiedSidebarRow) => number | null;
}

export interface UnifiedStandingFrame {
  readonly accessory?: ReactNode;
  readonly dragging: boolean;
  readonly dropTarget: boolean;
  readonly dragOffsetY: number;
  readonly menuTarget: boolean;
  readonly onMenu: (anchor: DOMRect, opener: HTMLElement | null, atCursor: boolean, focusFirst?: boolean) => void;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, id: string) => void;
}

/**
 * 통합 사이드바 — 머신 머리글과 머신별 섹션 반복 없이, 배치 한 벌에 모든 머신의 사령관을 그린다.
 * 슬롯 기반 단일 경로만 유지하며, 브라우저는 호출자가 로컬 섹션 경로를 그린다.
 */
export function UnifiedSidebarList({ list, unified, standingCommodores, commodoresLoaded = true, owningCommodoreId, onOpenHomeCommodore, standingMenu }: {
  readonly standingCommodores: readonly SidebarCommodore[];
  readonly commodoresLoaded?: boolean;
  readonly list: () => HTMLElement | null;
  readonly unified: UnifiedSidebarController;
  /** 지금 문서가 연 사령관 — 같은 이름이 여러 머신에 있어도 지금 콘솔의 것만 밝힌다. */
  readonly owningCommodoreId: string | null;
  /** 집 행을 지금 문서(집)에서 여는 일 — 부모의 사령관 머리 열기와 같다. */
  readonly onOpenHomeCommodore: (row: UnifiedSidebarRow) => void;
  /** 서 있는 콘솔 행의 기존 사령관 동작. 없으면 통합 이동·새 섹션만 둔다. */
  readonly standingMenu?: UnifiedStandingMenu | null;
}) {
  const t = useT();
  const compact = useSideBarContentCompact();
  const hideSidebarCommanders = useDeviceDisplaySettingsStore().state?.sidebarHideCommanders === true;
  const layout = unified.layout;
  const serverStores = useOptionalServerStores();
  const activeServerStore = useOptionalActiveServerStore();
  const slots = useOptionalScreenSlots();
  const homeStoreId = slots?.connections.home?.id ?? null;
  const storeById = useMemo(() => new Map(serverStores.map((store) => [store.id, store])), [serverStores]);
  const [drag, setDrag] = useState<UnifiedDragState | null>(null);
  const dragRef = useRef<UnifiedDragState | null>(null);
  const orderedKeysRef = useRef<readonly string[]>([]);
  const runRef = useRef(unified.run);
  runRef.current = unified.run;
  const runLayoutSections = useRef(layout?.sections.length ?? 0);
  runLayoutSections.current = layout?.sections.length ?? 0;

  // 인증서가 바뀐 머신의 마지막 목록은 그리지 않는다 — 행이 없으면 맨 아래 알림 줄이 재페어링으로 이끈다. 배치는 layout.order에 남는다.
  const rows = useMemo(() => {
    const standingById = new Map(standingCommodores.map((commodore) => [commodore.commodoreId, commodore]));
    const isRowActive = (row: UnifiedSidebarRow): boolean =>
      activeServerStore !== null && row.entryId === activeServerStore.id;
    const currentMachine = activeServerStore !== null
      ? unified.machines.find((machine) => machine.entryId === activeServerStore.id)
      : undefined;
    const nextRows = unified.rows
      .filter((row) => row.status !== "untrusted" && (!isRowActive(row) || !commodoresLoaded || row.status === "unreachable" || standingById.has(row.commodoreId)))
      .map((row) => {
        const commodore = isRowActive(row) ? standingById.get(row.commodoreId) : null;
        return commodore ? { ...row, name: commodore.alias ?? commodore.label } : row;
      });
    // 현재 Console은 명부의 개수·바이트 상한이나 첫 폴링을 기다리지 않는다.
    if (currentMachine && currentMachine.status !== "untrusted" && currentMachine.status !== "unreachable") {
      for (const commodore of standingCommodores) {
        if (nextRows.some((row) => row.consoleId === currentMachine.consoleId && row.commodoreId === commodore.commodoreId)) continue;
        nextRows.push({
          consoleId: currentMachine.consoleId,
          commodoreId: commodore.commodoreId,
          name: commodore.alias ?? commodore.label,
          home: currentMachine.home,
          entryId: currentMachine.entryId,
          machineLabel: currentMachine.label,
          machineAddress: currentMachine.address,
          status: currentMachine.status,
        });
      }
    }
    return nextRows;
  }, [unified.rows, unified.machines, standingCommodores, commodoresLoaded, activeServerStore]);

  const byKey = useMemo(() => {
    const map = new Map<string, UnifiedSidebarRow>();
    for (const row of rows) map.set(unifiedRowKey(row), row);
    return map;
  }, [rows]);

  const orderedKeys = useMemo(() => {
    if (!layout) return [];
    const keys = layout.order.map(unifiedRowKey);
    for (const row of rows) {
      const key = unifiedRowKey(row);
      if (!keys.includes(key)) keys.push(key);
    }
    return keys;
  }, [layout, rows]);
  useEffect(() => { orderedKeysRef.current = orderedKeys; });

  const membership = useMemo(() => {
    const map = new Map<string, string>();
    if (!layout) return map;
    for (const item of layout.membership) map.set(unifiedRowKey(item), item.sectionId);
    return map;
  }, [layout]);

  const updateDrag = (next: UnifiedDragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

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
      const chips = list();
      autoScrollUnifiedSideBar(event.clientY, chips);
      const dropIndex = theaterDropIndexFromPoint(event.clientY, orderedKeysRef.current, chips instanceof HTMLOListElement ? chips : null, current.sourceKey);
      const sectionDrop = commodoreSectionDropFromPoint(event.clientX, event.clientY, chips, current.sourceKey);
      updateDrag({ ...current, currentY: event.clientY, dragging: true, dropIndex, sectionDrop });
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      const snap = dragRef.current;
      updateDrag(null);
      if (!snap?.dragging) return;
      const row = parseUnifiedRowKey(snap.sourceKey);
      if (!row) return;
      const drop = snap.sectionDrop;
      const sectionCount = runLayoutSections.current;
      if (drop) {
        const target = drop.targetId ? parseUnifiedRowKey(drop.targetId) : null;
        if (drop.targetId && !target) return;
        runRef.current({
          op: "move", row, sectionId: drop.sectionId,
          ...(target ? { target, ...(drop.after === true ? { after: true as const } : {}) } : {}),
        });
        return;
      }
      // 섹션이 있으면 빈 틈에 떨어뜨린 끌기는 버린다 — 로컬 끌기와 같다. 섹션이 하나도 없을 때만 평평한 한 줄의 순서로 기록한다.
      if (sectionCount > 0) return;
      const rest = orderedKeysRef.current.filter((key) => key !== snap.sourceKey);
      const bounded = Math.max(0, Math.min(snap.dropIndex, rest.length));
      if (bounded >= rest.length) {
        const last = rest[rest.length - 1];
        const target = last ? parseUnifiedRowKey(last) : null;
        if (target) runRef.current({ op: "move", row, sectionId: null, target, after: true });
        return;
      }
      const target = parseUnifiedRowKey(rest[bounded]!);
      if (target) runRef.current({ op: "move", row, sectionId: null, target });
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

  const beginRowPointerDrag = (event: ReactPointerEvent<HTMLDivElement>, key: string) => {
    if (event.button !== 0) return;
    if (!orderedKeysRef.current.includes(key)) return;
    updateDrag({
      sourceKey: key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentY: event.clientY,
      dragging: false,
      dropIndex: orderedKeysRef.current.indexOf(key),
      sectionDrop: null,
    });
  };

  if (!layout) return null;
  const sections = layout.sections;
  const standingHome = activeServerStore !== null && homeStoreId !== null && activeServerStore.id === homeStoreId;
  const bucket = (sectionId: string | null) => orderedKeys.filter((key) => {
    if (!byKey.has(key)) return false;
    return (membership.get(key) ?? null) === sectionId;
  });

  const renderRow = (key: string, flat: boolean) => {
    const row = byKey.get(key);
    if (!row) return null;
    const index = orderedKeys.indexOf(key);
    const target = drag?.sectionDrop?.targetId === key;
    const targetStore = row.entryId ? (storeById.get(row.entryId) ?? null) : null;
    return <UnifiedCommodoreRow key={key} rowKey={key} row={row}
      screenStore={targetStore}
      screenActive={activeServerStore !== null && row.entryId === activeServerStore.id}
      compact={compact} hideCommanders={hideSidebarCommanders} standingHome={standingHome} unified={unified} owningCommodoreId={owningCommodoreId} onOpenHomeCommodore={onOpenHomeCommodore} standingMenu={standingMenu}
      dragging={drag?.sourceKey === key && drag.dragging} dragOffsetY={drag?.sourceKey === key && drag.dragging ? drag.currentY - drag.startY : 0}
      dropBefore={drag !== null && drag.dragging && drag.sourceKey !== key
        && (flat ? !drag.sectionDrop && drag.dropIndex === index : target && drag.sectionDrop?.after !== true)}
      dropAfter={drag !== null && drag.dragging && drag.sourceKey !== key
        && (flat ? !drag.sectionDrop && index === orderedKeys.length - 1 && drag.dropIndex === orderedKeys.length : target && drag.sectionDrop?.after === true)}
      onCancelPendingDrag={() => updateDrag(null)} onPointerDragStart={beginRowPointerDrag} />;
  };

  return <>
    {sections.map((section, index) => {
      const keys = bucket(section.id);
      const collapsed = section.collapsed;
      const dropTarget = !!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === section.id;
      return <UnifiedSection key={section.id} sectionId={section.id} name={section.name} collapsed={collapsed}
        count={keys.length} dropTarget={dropTarget} unified={unified} index={index} total={sections.length}>
        {collapsed ? null : keys.map((key) => renderRow(key, false))}
      </UnifiedSection>;
    })}
    {/* 섹션이 없으면 평평한 한 줄, 있으면 「섹션 없음」 머리로 둔다 — 로컬 목록과 같은 자리다. */}
    {sections.length === 0
      ? bucket(null).map((key) => renderRow(key, true))
      : <UnifiedSection sectionId={null} name={t("sidebar.commodoreSection.none")} collapsed={layout.unsectionedCollapsed}
          count={bucket(null).length} dropTarget={!!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === null}
          unified={unified} index={-1} total={sections.length}>
          {bucket(null).map((key) => renderRow(key, false))}
        </UnifiedSection>}
    {!compact ? <ScreenMachineNotices rows={rows} /> : null}
  </>;
}

/** 통합 배치의 섹션 머리 — 이름 바꾸기·옮기기·접기·지우기를 통합 명령으로 기록한다. */
function UnifiedSection({ sectionId, name, collapsed, count, dropTarget, unified, index, total, children }: {
  readonly sectionId: string | null;
  readonly name: string;
  readonly collapsed: boolean;
  readonly count: number;
  readonly dropTarget: boolean;
  readonly unified: UnifiedSidebarController;
  readonly index: number;
  readonly total: number;
  readonly children: ReactNode;
}) {
  const t = useT();
  const compact = useSideBarContentCompact();
  const header = useRef<HTMLButtonElement>(null);
  const restoreNameFocus = useRef(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [menuFocusFirst, setMenuFocusFirst] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useLayoutEffect(() => {
    if (restoreNameFocus.current && !editing) {
      restoreNameFocus.current = false;
      header.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  const openMenu = (anchor: DOMRect, focusFirst = false) => {
    setMenuFocusFirst(focusFirst);
    if (sectionId !== null) setMenu(anchor);
  };
  const longPress = useLongPress<HTMLButtonElement>((element) => openMenu(element.getBoundingClientRect()));
  const closeMenu = () => { setMenu(null); header.current?.focus({ preventScroll: true }); };
  const run = (command: UnifiedSidebarCommand) => { closeMenu(); unified.run(command); };

  return <li className={`workspace-commodore-section${dropTarget ? " is-drop-target" : ""}`} data-sidebar-section={sectionId ?? ""}>
    {compact ? <CompactSectionRule name={name} collapsed={collapsed} count={count} dropId={sectionId ?? ""} onToggle={() => { unified.run({ op: "collapse", sectionId, collapsed: !collapsed }); }} />
      : editing && sectionId !== null ? <SectionNameInput name={name} onDone={(value, viaKey) => {
      restoreNameFocus.current = viaKey;
      setEditing(false);
      if (sectionId !== null && value && value !== name) unified.run({ op: "rename", sectionId, name: value });
    }} /> : <button ref={header} type="button" className={`workspace-commodore-section-head${menu && sectionId !== null ? " is-menu-target" : ""}`}
      data-sidebar-section-drop={sectionId ?? ""} aria-expanded={!collapsed} title={name}
      onClick={() => { unified.run({ op: "collapse", sectionId, collapsed: !collapsed }); }}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); if (!longPress.claimContextMenu(event)) openMenu(new DOMRect(event.clientX, event.clientY, 0, 0)); }}
      onPointerDown={longPress.onPointerDown} onPointerMove={longPress.onPointerMove} onPointerUp={longPress.onPointerUp} onPointerCancel={longPress.onPointerCancel}
      onKeyDown={(event) => {
        if (sectionId !== null && event.key === "F2") { event.preventDefault(); setEditing(true); }
        if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") { event.preventDefault(); openMenu(event.currentTarget.getBoundingClientRect(), true); }
      }}>
      <span className="workspace-commodore-section-label">{name}</span>
      {collapsed ? <span className="workspace-commodore-section-count">{count}</span> : null}
      <ChevronGlyph direction={collapsed ? "right" : "down"} className="workspace-commodore-section-chevron" />
    </button>}
    {!collapsed ? <ol className="workspace-commodore-section-rows">
      {count > 0 ? children : <li className="workspace-commodore-section-empty" data-sidebar-section-drop={sectionId ?? ""} aria-hidden={compact ? true : undefined}>{compact ? null : t("sidebar.commodoreSection.empty")}</li>}
    </ol> : null}
    {menu && sectionId !== null ? <SectionMenu anchor={menu} focusFirst={menuFocusFirst} opener={header.current} label={t("sidebar.commodoreSection.actions", { name })} onClose={closeMenu}>
      <MenuItem icon={<PencilIcon />} onClick={() => { closeMenu(); setEditing(true); }}>{t("sidebar.commodoreSection.rename")}</MenuItem>
      <MenuItem icon={<ChevronGlyph direction="up" />} disabled={index <= 0} onClick={() => run({ op: "reorder", sectionId, direction: "up" })}>{t("sidebar.commodoreSection.up")}</MenuItem>
      <MenuItem icon={<ChevronGlyph direction="down" />} disabled={index >= total - 1} onClick={() => run({ op: "reorder", sectionId, direction: "down" })}>{t("sidebar.commodoreSection.down")}</MenuItem>
      <MenuItem icon={<PlusIcon />} onClick={() => { closeMenu(); unified.run({ op: "create", name: t("sidebar.commodoreSection.defaultName"), afterId: sectionId }); }}>{t("sidebar.commodoreSection.createBelow")}</MenuItem>
      <div className="theater-menu-divider" role="separator" />
      <MenuItem icon={<TrashIcon />} danger onClick={() => { setMenu(null); setDeleting(true); }}>{t("sidebar.commodoreSection.deleteMenu")}</MenuItem>
    </SectionMenu> : null}
    {deleting && sectionId !== null ? <ConfirmDialog question={t("sidebar.commodoreSection.deleteQuestion", { name })} cancelLabel={t("sidebar.commodore.cancel")}
      confirmLabel={t("sidebar.commodoreSection.delete")} danger busy={false} error={null}
      onCancel={() => setDeleting(false)}
      onConfirm={() => { setDeleting(false); unified.run({ op: "delete", sectionId, confirm: true }); }} /> : null}
  </li>;
}

/** 통합 배치의 사령관 행 — 비홈 행의 이름 바로 오른쪽에 머신 칩이 선다. 칩은 행 전환과 따로 머신 관리를 연다. */
function UnifiedCommodoreRow({ rowKey, row, screenStore, screenActive, compact, hideCommanders, standingHome, unified, owningCommodoreId, onOpenHomeCommodore, standingMenu, dragging, dragOffsetY, dropBefore, dropAfter, onCancelPendingDrag, onPointerDragStart }: {
  readonly rowKey: string;
  readonly row: UnifiedSidebarRow;
  readonly screenStore: ServerStore | null;
  readonly screenActive: boolean;
  readonly compact: boolean;
  readonly hideCommanders: boolean;
  readonly standingHome: boolean;
  readonly unified: UnifiedSidebarController;
  readonly owningCommodoreId: string | null;
  readonly onOpenHomeCommodore: (row: UnifiedSidebarRow) => void;
  readonly standingMenu?: UnifiedStandingMenu | null;
  readonly dragging: boolean;
  readonly dragOffsetY: number;
  readonly dropBefore: boolean;
  readonly dropAfter: boolean;
  readonly onCancelPendingDrag: () => void;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, key: string) => void;
}) {
  const { theWorld } = useFeatureRegistry();
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  // 꺼진 머신의 사령관도 연다. 대화 자리에 그 머신을 다시 켜는 길이 선다.
  const blocked = row.status === "untrusted" || row.status === "stopping";
  const standingHere = screenActive;
  const homeHere = standingHere || (row.home && standingHome);
  // 같은 이름의 사령관이 여러 머신에 있을 때, 지금 서 있는 콘솔의 그 사령관만 현재로 밝힌다.
  const current = owningCommodoreId !== null && row.commodoreId === owningCommodoreId
    && (row.home ? standingHome : standingHere);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [menuFocusFirst, setMenuFocusFirst] = useState(false);
  const [chipCard, setChipCard] = useState<{ readonly anchor: DOMRect; readonly opener: HTMLElement } | null>(null);
  const openProfile = (opener: HTMLElement) => {
    onCancelPendingDrag();
    setMenu(null);
    setChipCard({ anchor: opener.getBoundingClientRect(), opener });
  };
  const machineChip = !row.home && !compact && screenStore
    ? <UnifiedMachineChip row={row} store={screenStore} expanded={chipCard !== null} onOpen={openProfile} />
    : null;
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const openMenu = (anchor: DOMRect, returnFocus: HTMLElement | null, focusFirst = false) => {
    onCancelPendingDrag();
    returnFocusRef.current = returnFocus;
    setMenuFocusFirst(focusFirst);
    setMenu(anchor);
  };
  const closeMenu = () => {
    setMenu(null);
    const target = returnFocusRef.current;
    if (document.hasFocus()) target?.focus();
  };

  const open = (commanderId: string | null) => {
    // 서 있는 콘솔의 행은 전환 차단과 무관하게 문서 안에서 연다 — 차단 규칙은 다른 콘솔로 넘어갈 때만 본다.
    if (!homeHere && blocked) return;
    setMenu(null);
    setChipCard(null);
    if (homeHere) {
      if (commanderId !== null) {
        dispatchSidebarObjectiveSelection(theWorld, row.commodoreId, commanderId, openCommanderConversation);
        if (!row.commodoreId.startsWith("taskforce:")) selectBrowserSpaceForCommodore(row.commodoreId);
      } else onOpenHomeCommodore(row);
      return;
    }
    if (!screenStore || !runtime) return;
    // 월드가 앞에 있으면 월드 안에서 그 사령관을 연다. 화면의 서버는 월드가 그 머신으로 옮긴다.
    if (theWorld.getContext() === "world") {
      if (commanderId !== null) theWorld.focusObjective(row.commodoreId, commanderId);
      else if (row.commodoreId.startsWith("taskforce:")) theWorld.openTaskforce(row.commodoreId.slice("taskforce:".length));
      else theWorld.focusCommodore(row.commodoreId);
      return;
    }
    requestServerJump(runtime.servers, screenStore, { commodoreId: row.commodoreId, commanderId });
  };

  // 모든 머신의 줄은 같은 머리·목록 컴포넌트로 선다. 다른 것은 값의 출처뿐이다 — 고른 머신은 화면의 상태, 나머지는 명부다.
  const standingRow = standingHere && standingMenu && row.status !== "unreachable" ? row : null;
  const isTaskforce = row.commodoreId.startsWith("taskforce:");
  const locale = useConsoleLocale();
  const effectiveHat = useCommodoreEffectiveHat(row.commodoreId, homeHere ? undefined : screenStore);
  const attention = useServerAttention(screenStore);
  const { roster } = attention;
  // 닿지 않는 머신의 줄은 배치가 `run`·`commanders` 를 뺀다 — 마지막 명부의 상태를 지금 상태처럼 남기지 않는다.
  const reachable = row.run !== undefined;
  const board = useMemo(() => reachable && !isTaskforce ? readConsoleRosterBoard(roster, row.commodoreId) : null, [roster, row.commodoreId, reachable, isTaskforce]);
  const taskforce = useMemo(() => isTaskforce ? readConsoleRosterTaskforces(roster).find((item) => `taskforce:${item.id}` === row.commodoreId) ?? null : null, [roster, row.commodoreId, isTaskforce]);
  const legacyRows = useMemo(() => reachable && !board ? (row.commanders ?? []).map(legacyRosterRow) : [], [reachable, board, row.commanders]);
  const standingId = standingRow && !isTaskforce ? row.commodoreId : "";
  const liveState = useConsoleState();
  const liveFace = useCommodoreFaceFacts(standingId);
  const { sorted } = useCommanderRows(standingId, null);
  const live = liveFace && liveState.objectiveRecordsHydrated ? liveSignature(liveFace, sorted.filter((item) => isActiveSidebarRow(item.row)), liveState) : null;
  const rosterKey = useMemo(() => board ? rosterSignature(board) : null, [board]);
  const commodoreSettled = useRosterHandover(standingId !== "", live, rosterKey);
  const settled = isTaskforce ? standingRow !== null && (taskforce === null || (standingMenu?.taskforceSeq(row) ?? -1) >= taskforce.lastSeq) : commodoreSettled;
  const expanded = useCommanderExpanded(screenStore).has(row.commodoreId);
  const today = useLocalTodayIso();
  const readUnseen = useCallback(() => getIdleArrivalIds(screenStore), [screenStore]);
  const unseen = useSyncExternalStore(subscribeIdleArrival, readUnseen, readUnseen);
  const entries = useMemo(() => settled ? [] : (board?.rows ?? legacyRows).map((item) => rosterEntry(item, { commodoreId: row.commodoreId, today, steps: attention.steps, unseen, legacy: board === null })),
    [settled, board, legacyRows, row.commodoreId, today, attention.steps, unseen]);
  const dim = row.status === "unreachable";
  const renderMachineCard = () => {
    if (!chipCard || !screenStore) return null;
    return <ConsoleManagementPopover anchor={chipCard.anchor} opener={chipCard.opener} store={screenStore} onClose={() => setChipCard(null)} />;
  };

  const frame: UnifiedStandingFrame = {
    accessory: machineChip, dragging, dropTarget: dropBefore, dragOffsetY, menuTarget: menu !== null,
    onMenu: (anchor, opener, _atCursor, focusFirst) => openMenu(anchor, opener, focusFirst),
    onPointerDragStart: (event) => onPointerDragStart(event, rowKey),
  };
  const { onMenu, ...headerFrame } = frame;
  return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}${dim ? " is-unified-dim" : ""}`}
    data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={row.entryId}>
    <RosterScope store={settled ? null : screenStore} use={attention.use} roster={roster}>
      {settled && standingMenu ? standingMenu.renderHeader(row, frame) : rosterHeader({
        commodoreId: row.commodoreId, name: row.name, preview: row.preview, look: row.look ?? null, board, run: row.run, taskforce, hat: effectiveHat, language: locale,
        frame: { ...headerFrame, onContextMenu: onMenu, active: current, unavailable: blocked && !homeHere }, onOpen: () => open(null),
      })}
      {!compact && !hideCommanders && !isTaskforce && expanded ? <div className="side-bar-commander-list" data-keep-objective-active="">
        <SidebarCommanderList commodoreId={row.commodoreId} selectedId={standingRow ? standingMenu?.selectedObjective(row) ?? null : null}
          roster={settled ? null : { entries, more: board ? board.more ?? 0 : legacyRows.length > 0 ? row.moreCommanders ?? 0 : 0, onOpen: open }} />
      </div> : null}
    </RosterScope>
    {menu ? <UnifiedRowMenu anchor={menu} focusFirst={menuFocusFirst} opener={returnFocusRef.current} label={row.name} unified={unified} rowKey={rowKey} onClose={closeMenu} standingRow={standingRow} standingMenu={standingMenu} /> : null}
    {renderMachineCard()}
  </li>;
}

/**
 * 비홈 사령관 행의 이름 옆 머신 칩. 평상시엔 머신 톤의 화면 표식만 두고, 행에 올리거나 초점이 오면 머신 이름이 펼쳐진다.
 * 누르면 행을 전환하지 않고 그 머신의 관리 팝업을 바로 연다. 이름이 길면 이름이 먼저 줄고 칩은 남는다.
 */
function UnifiedMachineChip({ row, store, expanded, onOpen }: {
  readonly row: UnifiedSidebarRow;
  readonly store: ServerStore;
  readonly expanded: boolean;
  readonly onOpen: (opener: HTMLElement) => void;
}) {
  const t = useT();
  const tone = unifiedMachineTone(row.consoleId);
  const managed = useManagedServer(store);
  const update = useUpdateProgress(store);
  const attention = update.outcome === "failed" || update.outcome === "unconfirmed" || !!update.error;
  const updateLabel = attention ? t(update.outcome === "failed" ? "chrome.update.outcomeFailedTitle" : "chrome.target.unknown")
    : update.watching && t("chrome.system.update.updating");
  const status = managed.displayState === "stopped" ? t("fleet.machineOff")
    : managed.label ? t(managed.label)
    : row.status === "unreachable" ? t(managed.statusLabel) : updateLabel;
  const machine = [row.machineLabel, machineTag(store, t), status].filter(Boolean).join(" · ");
  const label = t("sidebar.unified.machineManage", { machine });
  return <button type="button" className="unified-machine-chip"
    style={{ "--mc": `var(--id-${tone})` } as CSSProperties}
    aria-label={label}
    title={label}
    aria-haspopup="dialog"
    data-update={attention ? "attention" : update.watching ? "running" : undefined}
    // 카드가 열린 동안 칩을 펼친 채로 두어 어느 칩에서 나온 카드인지 보인다.
    aria-expanded={expanded}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      onOpen(event.currentTarget);
    }}>
    {/* 접힌 상태에서도 머신 톤과 「어느 머신」이라는 신호만 남기는 화면 글리프. 접근 이름은 aria-label이 읽는다. */}
    <svg className="unified-machine-chip-glyph" viewBox="0 0 12 12" aria-hidden="true">
      <rect x="1.2" y="1.8" width="9.6" height="6.4" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 10.4h4M6 8.2v2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
    <span className="unified-machine-chip-label">{machine}</span>
  </button>;
}

/** 행의 ⋯·우클릭 메뉴 — 어느 머신 행이든 임의 섹션에 넣는다. 통합 명령으로만 기록한다. */
function UnifiedRowMenu({ anchor, focusFirst, opener, label, unified, rowKey, onClose, standingRow, standingMenu }: {
  readonly anchor: DOMRect;
  readonly focusFirst: boolean;
  readonly opener: HTMLElement | null;
  readonly label: string;
  readonly unified: UnifiedSidebarController;
  readonly rowKey: string;
  readonly onClose: () => void;
  /** 서 있는 콘솔의 행에만 든다. 없으면 통합 이동·새 섹션만 보인다. */
  readonly standingRow?: UnifiedSidebarRow | null;
  readonly standingMenu?: UnifiedStandingMenu | null;
}) {
  const t = useT();
  return <SectionMenu anchor={anchor} focusFirst={focusFirst} opener={opener} label={t("sidebar.commodoreSection.actions", { name: label })} onClose={onClose}>
    <UnifiedPlacementMenu unified={unified} rowKey={rowKey} onClose={onClose} />
    {standingRow && standingMenu ? standingMenu.renderItems(standingRow, onClose, opener) : null}
  </SectionMenu>;
}

/** 입력·초점은 기존 섹션 이동 메뉴, 배치만 통합 저장소로 보낸다. */
function UnifiedPlacementMenu({ unified, rowKey, onClose }: { readonly unified: UnifiedSidebarController; readonly rowKey: string; readonly onClose: () => void }) {
  const t = useT();
  const row = parseUnifiedRowKey(rowKey);
  const layout = unified.layout;
  if (!row || !layout) return null;
  return <CommodoreSectionMoveMenu rowId={rowKey} onClose={onClose} controller={{
    layout: { sections: layout.sections, membership: Object.fromEntries(layout.membership.map((item) => [unifiedRowKey(item), item.sectionId])) }, busy: false,
    run: ({ sectionId }) => unified.run({ op: "move", row, sectionId }),
    create: () => unified.run({ op: "create", name: t("sidebar.commodoreSection.defaultName"), row }),
  }} />;
}

/**
 * 넓은 통합 사이드바 하단에서 사령관 행이 없는 비홈 머신(중지/실패/시작·종료 중 WSL,
 * 끊김/미호환 SSH, 명부 조회 실패)을 — 사령관이 아직 없을 뿐인 머신은 알리지 않는다 — 상태와 복구 액션으로 표시한다.
 * 중지된 WSL은 절대 자동 시작하지 않으며 `shellManaged.run`은 사용자 클릭 시에만 호출한다.
 */
function ScreenMachineNotices({ rows }: { readonly rows: readonly UnifiedSidebarRow[] }) {
  const { current: fleet } = useFleets();
  const entryIdsWithRows = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) {
      if (row.entryId) set.add(row.entryId);
    }
    return set;
  }, [rows]);
  const orphanStores = (fleet?.machines ?? []).filter((store) => store !== fleet?.lead && !entryIdsWithRows.has(store.id));
  if (orphanStores.length === 0) return null;
  return <>
    {orphanStores.map((store) => <ScreenMachineNoticeRow key={store.id} store={store} />)}
  </>;
}

function ScreenMachineNoticeRow({ store }: { readonly store: ServerStore }) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const activeServer = useOptionalActiveServerStore();
  const label = useSlotValue(store.connection.label) || store.id;
  const connStatus = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  const managed = useManagedServer(store);
  const shouldReadAttention = connStatus === "open" && (!managed.isManaged || !managed.label);
  const attention = useServerAttention(shouldReadAttention ? store : null);
  const shellManaged = slots?.shell.managed ?? null;
  const manage = slots?.connections.manage ?? null;
  const isActive = activeServer?.id === store.id;
  const [cardState, setCardState] = useState<{ readonly anchor: DOMRect; readonly opener: HTMLElement } | null>(null);

  const isManagedTransitioning = managed.isManaged && isManagedTransitioningState(managed.displayState);
  const isManagedStopped = managed.isManaged && !isManagedTransitioning && (managed.displayState === "stopped" || managed.displayState === "failed");
  const openManageAction = (opener: HTMLElement) => {
    setCardState({ anchor: opener.getBoundingClientRect(), opener });
  };

  let statusText: string | null = null;
  let actions: ReactNode = null;

  if (isManagedStopped) {
    statusText = t(managed.statusLabel);
    actions = <>
      {shellManaged !== null && managed.actions.includes("start") ? (
        <button
          type="button"
          className="side-console-start"
          data-action="managed-start"
          onClick={() => { void shellManaged.run(store.id, "start"); }}
        >
          {t(managedActionLabel.start)}
        </button>
      ) : null}
    </>;
  } else if (isManagedTransitioning) {
    statusText = t(managed.statusLabel);
  } else if (connStatus === "unauthorized") {
    statusText = t("screen.status.unauthorized");
    actions = <>
      {manage !== null ? (
        <button
          type="button"
          className="side-console-cert"
          data-action="repair"
          onClick={() => openAddServerModal({ initialStep: "link" })}
        >
          {t("screen.status.repairSubmit")}
        </button>
      ) : null}
    </>;
  } else if (connStatus === "incompatible") {
    statusText = t("screen.status.incompatible");
    actions = <>
      <button
        type="button"
        className="side-console-enter"
        data-action="check-again"
        onClick={() => store.reopenByUser()}
      >
        {t("screen.status.checkAgain")}
      </button>
    </>;
  } else if (connStatus === "closed" || connStatus === "reconnecting" || connStatus === "connecting") {
    statusText = t(serverStatusMessageKey(connStatus));
    actions = <>
      {connStatus === "closed" ? (
        <button
          type="button"
          className="side-console-enter"
          data-action="reconnect"
          onClick={() => store.reopenByUser()}
        >
          {t("screen.servers.reconnect")}
        </button>
      ) : null}
      {runtime !== null && !isActive ? (
        <button
          type="button"
          className="side-console-cert"
          data-action="open-server"
          onClick={() => runtime.servers.select(store.id)}
        >
          {t("settings.remote.hosts.open")}
        </button>
      ) : null}
    </>;
  } else if (connStatus === "open") {
if (attention.rosterStatus === "unavailable" || attention.rosterStatus === "unsupported") {
      statusText = t(attention.rosterStatus === "unsupported" ? "screen.servers.rosterUnsupported" : "screen.servers.rosterUnavailable");
      actions = <>
        {attention.rosterStatus === "unavailable" ? (
          <button
            type="button"
            className="side-console-enter"
            data-action="retry-roster"
            onClick={() => refreshServerAttentionRoster(store)}
          >
            {t("common.retry")}
          </button>
        ) : null}
        {runtime !== null && !isActive ? (
          <button
            type="button"
            className="side-console-cert"
            data-action="switch-server"
            onClick={() => runtime.servers.select(store.id)}
          >
            {t("screen.servers.switchHere")}
          </button>
        ) : null}
      </>;
    } else {
      return null;
    }
  } else {
    return null;
  }

  return <>
    <li
      className="side-console-note unified-machine-notice"
      data-server-id={store.id}
      data-console-kind={store.connection.accessPath}
      data-status={connStatus}
      data-lifecycle={managed.lifecycle ?? undefined}
    >
      <p>
        <b>{label}</b>
        {machineTag(store, t) ? <>{" "}<span className="side-console-tag">{machineTag(store, t)}</span></> : null}
        {" · "}
        {statusText}
      </p>
      <div className="unified-machine-notice-actions">{actions}
        <button type="button" className="side-console-cert" data-action="machine-card" onClick={event => openManageAction(event.currentTarget)}>{t("chrome.consoles.manage")}</button>
      </div>
    </li>
    {cardState ? (
      <ConsoleManagementPopover
        anchor={cardState.anchor}
        opener={cardState.opener}
        store={store}
        onClose={() => setCardState(null)}
      />
    ) : null}
  </>;
}

export function ConsoleManagementPopover({ store, anchor, opener, onClose }: {
  store: ServerStore; anchor: DOMRect; opener: HTMLElement; onClose: () => void;
}) {
  const label = useSlotValue(store.connection.label);
  return <SectionMenu anchor={anchor} opener={opener} label={label} focusFirst={false} onClose={onClose} dialog>
    <ConsoleManagementSurface key={store.id} store={store} onClose={onClose} />
  </SectionMenu>;
}

/** 이 앱이 관리하는 콘솔에 닿는 길. 이 컴퓨터와 링크로 연결한 콘솔에는 표지가 없다. */
function machineTag(store: ServerStore, t: ReturnType<typeof useT>): string | null {
  const path = store.connection.accessPath;
  return path === "wsl" ? t("chrome.consoles.wslTag") : path === "ssh" ? t("chrome.consoles.sshTag") : null;
}
