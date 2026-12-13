import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { ChevronGlyph, ConfirmDialog } from "@fleet-console/ui/react";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import type {
  UnifiedSidebarCommand,
  UnifiedSidebarRef,
  UnifiedSidebarRow,
} from "@fleet-console/protocol/desktop/console-section";
import { useT } from "../../../../core/client/src/i18n/index.js";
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
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { IDENTITY_TONES, isIdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { commodoreAvatarKey, fallbackMongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { requestCommodoreCreate } from "../../../commodore/client/commodore-create-modal.js";
import { MongleAvatar } from "../components/mongle-avatar.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import { openObjectiveDetail } from "../../../objectives/client/unified-detail-nav.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { dispatchSidebarObjectiveSelection } from "./sidebar-context-navigator.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { useSideBarState } from "./objective-records-side-bar-store.js";
import { useLongPress } from "../long-press.js";
import { CommanderRosterRow } from "./console-roster.js";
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
 * 서 있는 콘솔 행에만 붙는 기존 사령관 동작. 항목과 조건은 비통합 분기의 TheaterActionsMenu와 같고,
 * 자리만 통합 행의 ⋯ 메뉴(통합 이동·새 섹션 아래)와 행 머리(별칭 입력)다. 다른 머신 행에는 주지 않는다.
 */
export interface UnifiedStandingMenu {
  readonly renderItems: (row: UnifiedSidebarRow, onClose: () => void, opener: HTMLElement | null) => ReactNode;
  /** 배치는 통합 스토어가, 현재 Console의 얼굴·목록·상호작용은 원래 라이브 렌더러가 소유한다. */
  readonly renderHeader: (row: UnifiedSidebarRow, frame: UnifiedStandingFrame) => ReactNode;
  readonly renderCommanders: (row: UnifiedSidebarRow) => ReactNode;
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
 * 슬롯 기반 단일 경로만 유지하며, 브라우저·모바일은 호출자가 로컬 섹션 경로를 그린다.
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
  const compact = useSideBarState().compact;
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
      .filter((row) => row.status !== "untrusted" && (!isRowActive(row) || !commodoresLoaded || standingById.has(row.commodoreId)))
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
      compact={compact} standingHome={standingHome} unified={unified} owningCommodoreId={owningCommodoreId} onOpenHomeCommodore={onOpenHomeCommodore} standingMenu={standingMenu}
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
  const compact = useSideBarState().compact;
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
function UnifiedCommodoreRow({ rowKey, row, screenStore, screenActive, compact, standingHome, unified, owningCommodoreId, onOpenHomeCommodore, standingMenu, dragging, dragOffsetY, dropBefore, dropAfter, onCancelPendingDrag, onPointerDragStart }: {
  readonly rowKey: string;
  readonly row: UnifiedSidebarRow;
  readonly screenStore: ServerStore | null;
  readonly screenActive: boolean;
  readonly compact: boolean;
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
  const blocked = row.status === "unreachable" || row.status === "untrusted" || row.status === "stopping";
  const standingHere = screenActive;
  const homeHere = standingHere || (row.home && standingHome);
  // 같은 이름의 사령관이 여러 머신에 있을 때, 지금 서 있는 콘솔의 그 사령관만 현재로 밝힌다.
  const current = owningCommodoreId !== null && row.commodoreId === owningCommodoreId
    && (row.home ? standingHome : standingHere);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [menuFocusFirst, setMenuFocusFirst] = useState(false);
  const [chipCard, setChipCard] = useState<{ readonly anchor: DOMRect; readonly opener: HTMLElement } | null>(null);
  const slots = useOptionalScreenSlots();
  const screenManaged = useManagedServer(screenStore);
  const openDetails = slots?.shell.managed?.openDetails ?? null;
  // 칩은 행 전환 없이 그 머신의 관리 팝업을 바로 연다. 이 런타임이 관리하는 WSL은 런타임의 상세 대화상자,
  // 그 밖은 머신 카드(이름·상태·허용 동작)다.
  const chipOpensDetails = screenManaged.isManaged && openDetails !== null;
  const chipAvailable = screenStore !== null;
  /** 카드를 연 칩을 함께 남긴다 — Escape로 닫을 때 그 칩으로 초점을 돌려준다. 상세 대화상자는 닫힐 때 직전 초점(칩)으로 돌아간다. */
  const openMachine = (opener: HTMLElement) => {
    onCancelPendingDrag();
    setMenu(null);
    if (screenStore && screenManaged.isManaged && openDetails) {
      opener.focus({ preventScroll: true });
      openDetails(screenStore.id);
      return;
    }
    setChipCard({ anchor: opener.getBoundingClientRect(), opener });
  };
  const machineChip = !row.home && !compact && chipAvailable
    ? <UnifiedMachineChip row={row} managed={screenManaged.isManaged} opensDialog={chipOpensDetails} expanded={chipCard !== null} onOpen={openMachine} />
    : null;
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const longPress = useLongPress<HTMLDivElement>((element) => openMenu(element.getBoundingClientRect(), returnFocusRef.current));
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
        dispatchSidebarObjectiveSelection(theWorld, row.commodoreId, commanderId, (commodoreId, objectiveId) => {
          if (theWorld.getContext() === "world") openCommanderConversation(commodoreId, objectiveId);
          else openObjectiveDetail({ commodoreId, objectiveId });
        });
        if (!row.commodoreId.startsWith("taskforce:")) selectBrowserSpaceForCommodore(row.commodoreId);
      } else onOpenHomeCommodore(row);
      return;
    }
    if (!screenStore || !runtime) return;
    requestServerJump(runtime.servers, screenStore, { commodoreId: row.commodoreId, commanderId });
  };

  const look = row.look ?? { base: fallbackMongleBase(commodoreAvatarKey(row.commodoreId)), tone: null };
  const tone = look.tone !== null && isIdentityTone(look.tone) ? look.tone : null;
  const avatarState = row.run === "waiting" ? "awaiting" : row.run === "working" ? "running" : "idle";
  // 서 있는 콘솔의 행에만 기존 사령관 동작을 둔다 — 별칭 입력은 행 머리에, 나머지는 ⋯ 메뉴의 통합 이동 아래에.
  const standingRow = standingHere && standingMenu ? row : null;
  // 대화가 없는 사령관은 둘째 줄을 비운다 — 이름 한 줄로 서고, 작업 중 물결은 이름이 그대로 진다.
  const previewText = row.preview && row.preview.length > 0 ? row.preview : null;
  const commanders = row.commanders ?? [];
  const moreCommanders = row.moreCommanders ?? 0;
  const dim = row.status === "unreachable";
  const renderMachineCard = () => {
    if (!chipCard || !screenStore) return null;
    return <ScreenMachineCard anchor={chipCard.anchor} opener={chipCard.opener} store={screenStore} isActive={standingHere} isHome={row.home} onClose={() => setChipCard(null)} />;
  };

  if (standingRow && standingMenu) return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}`}
    data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={row.entryId}>
    {standingMenu.renderHeader(row, { accessory: machineChip, dragging, dropTarget: dropBefore, dragOffsetY, menuTarget: menu !== null,
      onMenu: (anchor, opener, _atCursor, focusFirst) => openMenu(anchor, opener, focusFirst),
      onPointerDragStart: (event) => onPointerDragStart(event, rowKey) })}
    {!compact ? standingMenu.renderCommanders(row) : null}
    {menu ? <UnifiedRowMenu anchor={menu} focusFirst={menuFocusFirst} opener={returnFocusRef.current} label={row.name} unified={unified} rowKey={rowKey} onClose={closeMenu} standingRow={standingRow} standingMenu={standingMenu} /> : null}
    {renderMachineCard()}
  </li>;

  if (compact) {
    return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dim ? " is-unified-dim" : ""}`}
      data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={row.entryId}>
      <button type="button" className="unified-compact-row" title={`${row.name}${row.home ? "" : ` · ${row.machineLabel}`}`}
        aria-label={row.name} aria-disabled={blocked && !homeHere || undefined}
        onClick={() => open(null)}
        onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); openMenu(new DOMRect(event.clientX, event.clientY, 0, 0), null); }}>
        <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
          <MongleAvatar base={look.base} tone={tone} role="commodore" state={avatarState} size={32} label={row.name} decorative />
        </span>
      </button>
      {menu ? <UnifiedRowMenu anchor={menu} focusFirst={menuFocusFirst} opener={null} label={row.name} unified={unified} rowKey={rowKey} onClose={closeMenu} standingRow={standingRow} standingMenu={standingMenu} /> : null}
    </li>;
  }

  return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}${dim ? " is-unified-dim" : ""}`}
    data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={row.entryId}>
    <div
      className={`side-bar-theater-header side-bar-theater-header--split is-card unified-row-head${dragging ? " side-bar-theater-header--dragging" : ""}`}
      style={dragging ? ({ "--drag-dy": `${Math.round(dragOffsetY)}px` } as CSSProperties) : undefined}
      onContextMenu={(event) => {
        if (event.target instanceof Element && event.target.closest(".unified-machine-chip, .unified-row-menu-trigger")) return;
        event.preventDefault();
        event.stopPropagation();
        if (longPress.claimContextMenu(event)) return;
        openMenu(new DOMRect(event.clientX, event.clientY, 0, 0), null);
      }}
      onPointerDown={(event) => {
        if (event.target instanceof Element && (event.target.closest(".unified-machine-chip, .unified-row-menu-trigger") || event.target.closest("button.unified-machine-chip"))) return;
        longPress.onPointerDown(event);
        onPointerDragStart(event, rowKey);
      }}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={() => { longPress.onPointerUp(); }}
      onPointerCancel={longPress.onPointerCancel}
    >
      <button
        type="button"
        className="side-bar-theater-activate"
        aria-label={row.name}
        aria-disabled={blocked && !homeHere || undefined}
        title={row.home ? row.name : `${row.name} · ${row.machineLabel}`}
        onClick={() => open(null)}
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          openMenu(event.currentTarget.getBoundingClientRect(), event.currentTarget, true);
        }}
      />
      <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
        <MongleAvatar base={look.base} tone={tone} role="commodore" state={avatarState} size={32} label={row.name} decorative />
      </span>
      <span className="side-bar-theater-text">
        <span className="unified-row-line">
          <span className={row.run === "working" ? "side-bar-theater-name is-live" : "side-bar-theater-name"} onClick={() => open(null)}>{row.name}</span>
          {machineChip}
        </span>
        {previewText !== null ? <span className="side-bar-theater-sub">{previewText}</span> : null}
      </span>
      <button type="button" className="unified-row-menu-trigger" aria-label={t("sidebar.commodoreSection.actions", { name: row.name })}
        title={t("sidebar.commodoreSection.actions", { name: row.name })}
        onClick={(event) => openMenu(event.currentTarget.getBoundingClientRect(), event.currentTarget, event.detail === 0)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1" fill="currentColor" /><circle cx="8" cy="8" r="1" fill="currentColor" /><circle cx="12.5" cy="8" r="1" fill="currentColor" /></svg>
      </button>
    </div>
    {!compact && (commanders.length > 0 || moreCommanders > 0) ? <div className="side-bar-commander-list" data-keep-objective-active="">
      <div className="commander-tab">
        <ol className="commander-tab-list side-bar-group-chips">
          {commanders.map((commander) => <CommanderRosterRow key={commander.id} commander={commander} blocked={blocked && !homeHere}
            onOpen={() => open(commander.id)} />)}
        </ol>
        {moreCommanders > 0 ? <p className="side-console-more">{t("chrome.consoles.rosterMore", { count: String(moreCommanders) })}</p> : null}
      </div>
    </div> : null}
    {menu ? <UnifiedRowMenu anchor={menu} focusFirst={menuFocusFirst} opener={returnFocusRef.current} label={row.name} unified={unified} rowKey={rowKey} onClose={closeMenu} standingRow={standingRow} standingMenu={standingMenu} /> : null}
    {renderMachineCard()}
  </li>;
}

/**
 * 비홈 사령관 행의 이름 옆 머신 칩. 평상시엔 머신 톤의 화면 표식만 두고, 행에 올리거나 초점이 오면 머신 이름이 펼쳐진다.
 * 누르면 행을 전환하지 않고 그 머신의 관리 팝업을 바로 연다. 이름이 길면 이름이 먼저 줄고 칩은 남는다.
 */
function UnifiedMachineChip({ row, managed, opensDialog, expanded, onOpen }: {
  readonly row: UnifiedSidebarRow;
  readonly managed: boolean;
  /** 런타임 상세 대화상자로 바로 가는가. 거짓이면 칩에 붙는 머신 카드 메뉴다. */
  readonly opensDialog: boolean;
  readonly expanded: boolean;
  readonly onOpen: (opener: HTMLElement) => void;
}) {
  const t = useT();
  const tone = unifiedMachineTone(row.consoleId);
  const machine = managed && !row.home ? `${row.machineLabel} · WSL` : row.machineLabel;
  const label = t("sidebar.unified.machineManage", { machine });
  return <button type="button" className="unified-machine-chip"
    style={{ "--mc": `var(--id-${tone})` } as CSSProperties}
    aria-label={label}
    title={label}
    aria-haspopup={opensDialog ? "dialog" : "menu"}
    // 카드가 열린 동안 칩을 펼친 채로 두어 어느 칩에서 나온 카드인지 보인다.
    aria-expanded={opensDialog ? undefined : expanded}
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

function UnifiedMachineRenameForm({ inputRef, entry, name, onChange, onCancel, onSubmit, onForget }: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly entry: { readonly label: string; readonly active: boolean };
  readonly name: string;
  readonly onChange: (value: string) => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
  readonly onForget: () => void;
}) {
  const t = useT();
  usePopupDismiss({
    open: true,
    surfaceRef: inputRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => onCancel(),
  });
  return <form className="side-console-form unified-machine-rename-form" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
    <input ref={inputRef} autoFocus aria-label={t("settings.remote.hosts.rename")} value={name} maxLength={120} onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onCancel(); } }} />
    <div><button type="submit" disabled={!name.trim()}>{t("chrome.consoles.save")}</button><button type="button" onClick={onCancel}>{t("common.cancel")}</button>
      {!entry.active ? <button type="button" className="is-danger unified-machine-forget" aria-label={`${entry.label}: ${t("settings.remote.hosts.forget")}`} title={t("settings.remote.hosts.forget")} onClick={onForget}>{t("settings.remote.hosts.forget")}</button> : null}</div>
  </form>;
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
 * 끊김/미인증/미호환 원격, 빈 명부/명부 조회 실패 원격·WSL)을 상태와 복구 액션으로 표시한다.
 * 중지된 WSL은 절대 자동 시작하지 않으며 `shellManaged.run`은 사용자 클릭 시에만 호출한다.
 */
function ScreenMachineNotices({ rows }: { readonly rows: readonly UnifiedSidebarRow[] }) {
  const serverStores = useOptionalServerStores();
  const slots = useOptionalScreenSlots();
  const homeStoreId = slots?.connections.home?.id ?? null;
  const entryIdsWithRows = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) {
      if (row.entryId) set.add(row.entryId);
    }
    return set;
  }, [rows]);
  const orphanStores = serverStores.filter(
    (store) => store.id !== homeStoreId && store.kind !== "home" && !entryIdsWithRows.has(store.id),
  );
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
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [cardState, setCardState] = useState<{ readonly anchor: DOMRect; readonly opener: HTMLElement } | null>(null);

  const isManagedTransitioning = managed.isManaged && isManagedTransitioningState(managed.displayState);
  const isManagedStopped = managed.isManaged && !isManagedTransitioning && (managed.displayState === "stopped" || managed.displayState === "failed");
  const isRemote = !managed.isManaged;

  const openManageAction = (opener: HTMLElement) => {
    if (managed.isManaged && shellManaged?.openDetails) {
      opener.focus({ preventScroll: true });
      shellManaged.openDetails(store.id);
      return;
    }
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
      {shellManaged?.openDetails ? (
        <button
          type="button"
          className="side-console-cert"
          data-action="managed-details"
          onClick={(event) => openManageAction(event.currentTarget)}
        >
          {t("chrome.consoles.manage")}
        </button>
      ) : null}
    </>;
  } else if (isManagedTransitioning) {
    statusText = t(managed.statusLabel);
    actions = shellManaged?.openDetails ? (
      <button
        type="button"
        className="side-console-cert"
        data-action="managed-details"
        onClick={(event) => openManageAction(event.currentTarget)}
      >
        {t("chrome.consoles.manage")}
      </button>
    ) : null;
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
      {isRemote && manage !== null ? (
        <button
          type="button"
          className="side-console-cert unified-machine-forget"
          data-action="forget-server"
          aria-label={`${label}: ${t("settings.remote.hosts.forget")}`}
          onClick={() => setConfirmForget(true)}
        >
          {t("settings.remote.hosts.forget")}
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
      {isRemote && manage !== null ? (
        <button
          type="button"
          className="side-console-cert unified-machine-forget"
          data-action="forget-server"
          aria-label={`${label}: ${t("settings.remote.hosts.forget")}`}
          onClick={() => setConfirmForget(true)}
        >
          {t("settings.remote.hosts.forget")}
        </button>
      ) : null}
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
      {managed.isManaged && shellManaged?.openDetails ? (
        <button
          type="button"
          className="side-console-cert"
          data-action="managed-details"
          onClick={(event) => openManageAction(event.currentTarget)}
        >
          {t("chrome.consoles.manage")}
        </button>
      ) : null}
      {isRemote && manage !== null ? (
        <button
          type="button"
          className="side-console-cert unified-machine-forget"
          data-action="forget-server"
          aria-label={`${label}: ${t("settings.remote.hosts.forget")}`}
          onClick={() => setConfirmForget(true)}
        >
          {t("settings.remote.hosts.forget")}
        </button>
      ) : null}
    </>;
  } else if (connStatus === "open") {
    if (attention.rosterStatus === "ok" && (attention.roster?.commodores.length ?? 0) === 0) {
      statusText = t("screen.servers.emptyRoster");
      actions = <>
        {access !== "monitoring" ? (
          <button
            type="button"
            className="side-console-enter"
            data-action="create-commodore"
            onClick={() => requestCommodoreCreate()}
          >
            {t("sidebar.commodore.createTitle")}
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
        <button
          type="button"
          className="side-console-cert"
          data-action={managed.isManaged ? "managed-details" : "machine-card"}
          onClick={(event) => openManageAction(event.currentTarget)}
        >
          {t("chrome.consoles.manage")}
        </button>
      </>;
    } else if (attention.rosterStatus === "unavailable" || attention.rosterStatus === "unsupported") {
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
        <button
          type="button"
          className="side-console-cert"
          data-action={managed.isManaged ? "managed-details" : "machine-card"}
          onClick={(event) => openManageAction(event.currentTarget)}
        >
          {t("chrome.consoles.manage")}
        </button>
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
      data-console-kind={managed.isManaged ? "wsl" : "remote"}
      data-status={connStatus}
      data-lifecycle={managed.lifecycle ?? undefined}
    >
      <p>
        <b>{label}</b>
        {managed.isManaged ? <>{" "}<span className="side-console-tag">{t("chrome.consoles.wslTag")}</span></> : null}
        {" · "}
        {statusText}
      </p>
      {actions ? <div className="unified-machine-notice-actions">{actions}</div> : null}
    </li>
    {cardState ? (
      <ScreenMachineCard
        anchor={cardState.anchor}
        opener={cardState.opener}
        store={store}
        isActive={isActive}
        isHome={false}
        onClose={() => setCardState(null)}
      />
    ) : null}
    {confirmForget && manage !== null ? (
      <ConfirmDialog
        question={t("screen.servers.forgetConfirmTitle", { name: label })}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("screen.servers.forget")}
        danger
        busy={forgetting}
        error={null}
        onCancel={() => setConfirmForget(false)}
        onConfirm={() => {
          setForgetting(true);
          void manage.forget(store.id).finally(() => {
            setForgetting(false);
            setConfirmForget(false);
          });
        }}
      />
    ) : null}
  </>;
}

/**
 * 새 Desktop 다중 서버 자리 기반 머신 카드 — 주소·출처를 노출하지 않고 `detail`·상태와
 * `useManagedServer(store)`의 허용 동작(`start`/`restart`/`stop`·상세 관리) 또는 원격 `rename`·`forget`·복구 동작을 둔다.
 */
export function ScreenMachineCard({ anchor, opener, store, isActive, isHome, onClose }: {
  readonly anchor: DOMRect;
  readonly opener: HTMLElement;
  readonly store: ServerStore;
  readonly isActive: boolean;
  readonly isHome: boolean;
  readonly onClose: () => void;
}) {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const connStatus = useSlotValue(store.connection.status);
  const managed = useManagedServer(store);
  const manage = slots?.connections.manage ?? null;
  const shellManaged = slots?.shell.managed ?? null;
  const [editing, setEditing] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(label);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const statusText = managed.label
    ? t(managed.label)
    : connStatus === "open"
      ? t("sidebar.unified.connected")
      : t(managed.statusLabel);
  const metaText = [detail, statusText].filter(Boolean).join(" · ");
  const isRemote = !isHome && !managed.isManaged;

  return <>
    <SectionMenu anchor={anchor} focusFirst={false} opener={opener} label={label} onClose={onClose}>
      <div className="unified-machine-card" role="presentation" data-server-id={store.id} data-lifecycle={managed.lifecycle ?? undefined}>
        <b>{label}</b>
        {metaText ? <div>{metaText}</div> : null}
        {managed.isManaged && shellManaged !== null ? <>
          {managed.actions.map((action) => (
            <button
              key={action}
              type="button"
              className={action === "start" ? "side-console-start" : "side-console-cert"}
              onClick={() => { onClose(); void shellManaged.run(store.id, action); }}
            >
              {t(managedActionLabel[action])}
            </button>
          ))}
          {!isHome && shellManaged.openDetails ? (
            <button type="button" className="side-console-cert" onClick={() => { onClose(); shellManaged.openDetails?.(store.id); }}>
              {t("chrome.consoles.manageThis")}
            </button>
          ) : null}
        </> : null}
        {!managed.isManaged && connStatus === "closed" ? (
          <button type="button" className="side-console-enter" onClick={() => { onClose(); store.reopenByUser(); }}>
            {t("screen.servers.reconnect")}
          </button>
        ) : null}
        {!managed.isManaged && connStatus === "unauthorized" && manage !== null ? (
          <button type="button" className="side-console-cert" onClick={() => { onClose(); openAddServerModal({ initialStep: "link" }); }}>
            {t("screen.status.repairSubmit")}
          </button>
        ) : null}
        {!managed.isManaged && connStatus === "incompatible" ? (
          <button type="button" className="side-console-enter" onClick={() => { onClose(); store.reopenByUser(); }}>
            {t("screen.status.checkAgain")}
          </button>
        ) : null}
        {isRemote && manage !== null && !editing ? (
          <button
            type="button"
            className="side-console-cert unified-machine-rename"
            aria-label={`${label}: ${t("settings.remote.hosts.rename")}`}
            title={t("settings.remote.hosts.rename")}
            onClick={() => { setName(label); setEditing(true); }}
          >
            {t("settings.remote.hosts.rename")}
          </button>
        ) : null}
        {isRemote && manage !== null && editing ? (
          <UnifiedMachineRenameForm
            inputRef={renameInputRef}
            entry={{ label, active: isActive }}
            name={name}
            onChange={setName}
            onCancel={() => setEditing(false)}
            onSubmit={() => {
              const next = name.trim();
              if (!next || busy) return;
              setBusy(true);
              void manage.rename(store.id, next).finally(() => { setBusy(false); setEditing(false); });
            }}
            onForget={() => { setEditing(false); setConfirmForget(true); }}
          />
        ) : null}
      </div>
    </SectionMenu>
    {confirmForget && manage !== null ? (
      <ConfirmDialog
        question={t("screen.servers.forgetConfirmTitle", { name: label })}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("screen.servers.forget")}
        danger
        busy={busy}
        error={null}
        onCancel={() => setConfirmForget(false)}
        onConfirm={() => {
          setBusy(true);
          void manage.forget(store.id).finally(() => { setBusy(false); setConfirmForget(false); onClose(); });
        }}
      />
    ) : null}
  </>;
}
