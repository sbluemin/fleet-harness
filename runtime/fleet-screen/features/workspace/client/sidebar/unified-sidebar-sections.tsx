import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { ChevronGlyph, ConfirmDialog } from "@fleet-console/ui/react";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import {
  consoleSectionManageable,
  consoleSwitchBlocked,
  type ConsoleSections,
} from "../../../remote-access/client/console-sections.js";
import type { ConsoleSectionEntry } from "@fleet-console/protocol/desktop/console-section";
import type {
  UnifiedSidebarCommand,
  UnifiedSidebarMachine,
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
import { useServerAttention } from "../../../../core/client/src/runtime/server-attention.js";
import { openAddServerModal, requestServerJump } from "../../../../core/client/src/runtime/server-navigation.js";
import { managedActionLabel, useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { IDENTITY_TONES, isIdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { commodoreAvatarKey, fallbackMongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { MongleAvatar } from "../components/mongle-avatar.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import { openCommanderRowGlyphTab } from "../commander-tab/commander-popups.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { useRemoteSidebarDirectory } from "./remote-sidebar-store.js";
import { RemoteSidebarRow } from "./remote-sidebar-row.js";
import type { SidebarRemotePage } from "@fleet-console/protocol/features/workspace/shared/sidebar-remote";
import { useSideBarState } from "./objective-records-side-bar-store.js";
import { useLongPress } from "../long-press.js";
import { CommanderRosterRow, currentRightPanel } from "./console-roster.js";
import { CommodoreSectionMoveMenu, CompactSectionRule, MenuItem, SectionMenu, SectionNameInput } from "./commodore-sidebar-sections.js";
import { PlusIcon, TrashIcon, PencilIcon } from "./sidebar-menu-icons.js";
import { commodoreSectionDropFromPoint, theaterDropIndexFromPoint, type CommodoreSectionDrop } from "./objective-records-side-bar-hit-test.js";
import { resolveStoreMachineId, type UnifiedSidebarController } from "./unified-sidebar.js";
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

/** 통합 배치 행 키 — 셸 명령의 ref와 같은 두 id를 잇는다. data-theater-id에도 이 값을 둔다. */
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

/**
 * 셸 진입점. `entryId`는 이 창의 불투명 id라 이름·주소가 같은 머신도 갈리지 않는다.
 * 옛 셸이 id를 안 실으면 이름·주소로 남긴다.
 */
export function unifiedEntryForMachine<T extends { readonly id: string; readonly home: boolean; readonly label: string; readonly address: string }>(entries: readonly T[], machine: { readonly entryId?: string; readonly home: boolean; readonly label: string; readonly address: string }): T | null {
  if (machine.entryId) {
    const match = entries.find((entry) => entry.id === machine.entryId);
    if (match) return match;
  }
  if (machine.home) return entries.find((entry) => entry.home) ?? null;
  return entries.find((entry) => !entry.home && entry.label === machine.label && entry.address === machine.address)
    ?? entries.find((entry) => !entry.home && entry.label === machine.label)
    ?? null;
}
export function unifiedEntryForRow<T extends { readonly id: string; readonly home: boolean; readonly label: string; readonly address: string }>(entries: readonly T[], row: Pick<UnifiedSidebarRow, "home" | "machineLabel" | "machineAddress" | "entryId">): T | null {
  return unifiedEntryForMachine(entries, { entryId: row.entryId, home: row.home, label: row.machineLabel, address: row.machineAddress });
}

function rowBlocked(entry: ConsoleSectionEntry | null, status: UnifiedSidebarRow["status"]): boolean {
  if (entry) return consoleSwitchBlocked(entry);
  return status === "unreachable" || status === "untrusted" || status === "stopping";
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
  /** 배치는 셸이, 현재 Console의 얼굴·목록·상호작용은 원래 라이브 렌더러가 소유한다. */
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
 * 셸 능력이 없을 때(브라우저·모바일·옛 셸)는 호출자가 옛 경로를 그대로 그린다.
 */
export function UnifiedSidebarList({ consoles, list, unified, standingCommodores, commodoresLoaded = true, owningCommodoreId, onOpenHomeCommodore, standingMenu }: {
  readonly consoles: ConsoleSections;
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
  const isScreenMode = unified.mode === "screen";
  const serverStores = useOptionalServerStores();
  const activeServerStore = useOptionalActiveServerStore();
  const slots = useOptionalScreenSlots();
  const homeStoreId = slots?.connections.home?.id ?? null;
  const storeById = useMemo(() => new Map(serverStores.map((store) => [store.id, store])), [serverStores]);
  const remoteDirectory = useRemoteSidebarDirectory(consoles);
  const [drag, setDrag] = useState<UnifiedDragState | null>(null);
  const dragRef = useRef<UnifiedDragState | null>(null);
  const orderedKeysRef = useRef<readonly string[]>([]);
  const runRef = useRef(unified.run);
  runRef.current = unified.run;
  const runLayoutSections = useRef(layout?.sections.length ?? 0);
  runLayoutSections.current = layout?.sections.length ?? 0;

  // 인증서가 바뀐 머신의 마지막 목록은 그리지 않는다 — 행이 없으면 맨 아래 알림 줄이 재검토로 이끈다. 배치는 layout.order에 남는다.
  const rows = useMemo(() => {
    const standingById = new Map(standingCommodores.map((commodore) => [commodore.commodoreId, commodore]));
    const isMachineActive = (machine: UnifiedSidebarMachine): boolean =>
      isScreenMode
        ? activeServerStore !== null && machine.entryId === activeServerStore.id
        : unifiedEntryForMachine(consoles.entries, machine)?.active === true;
    const isRowActive = (row: UnifiedSidebarRow): boolean =>
      isScreenMode
        ? activeServerStore !== null && row.entryId === activeServerStore.id
        : unifiedEntryForRow(consoles.entries, row)?.active === true;
    const currentMachine = unified.machines.find((machine) => isMachineActive(machine));
    const rows = unified.rows
      .filter((row) => row.status !== "untrusted" && (!isRowActive(row) || !commodoresLoaded || standingById.has(row.commodoreId)))
      .map((row) => {
        const commodore = isRowActive(row) ? standingById.get(row.commodoreId) : null;
        return commodore ? { ...row, name: commodore.alias ?? commodore.label } : row;
      });
    // 현재 Console은 명부의 개수·바이트 상한이나 첫 폴링을 기다리지 않는다.
    if (currentMachine) for (const commodore of standingCommodores) {
      if (rows.some((row) => row.consoleId === currentMachine.consoleId && row.commodoreId === commodore.commodoreId)) continue;
      rows.push({ consoleId: currentMachine.consoleId, commodoreId: commodore.commodoreId, name: commodore.alias ?? commodore.label,
        home: currentMachine.home, entryId: currentMachine.entryId, machineLabel: currentMachine.label, machineAddress: currentMachine.address, status: currentMachine.status });
    }
    if (!isScreenMode) {
      for (const machine of unified.machines) {
        const entry = unifiedEntryForMachine(consoles.entries, machine);
        const page = entry && remoteDirectory.get(entry.id);
        if (!page) continue;
        for (const commodore of page.commodores) {
          const existing = rows.findIndex((row) => row.consoleId === machine.consoleId && row.commodoreId === commodore.id);
          const row = { consoleId: machine.consoleId, commodoreId: commodore.id, name: commodore.name, home: machine.home,
            entryId: machine.entryId, machineLabel: machine.label, machineAddress: machine.address, status: machine.status };
          if (existing >= 0) rows[existing] = { ...rows[existing]!, ...row }; else rows.push(row);
        }
        // 완전한 페이지 목록이 온 뒤에만 삭제를 반영한다. 예전 명부의 40명 cap을 삭제로 해석하지 않는다.
        for (let index = rows.length - 1; index >= 0; index--) if (rows[index]!.consoleId === machine.consoleId && !page.commodores.some((item) => item.id === rows[index]!.commodoreId)) rows.splice(index, 1);
      }
    }
    return rows;
  }, [unified.rows, unified.machines, consoles.entries, standingCommodores, commodoresLoaded, remoteDirectory, isScreenMode, activeServerStore]);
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
  const standingHome = isScreenMode
    ? (activeServerStore !== null && homeStoreId !== null && activeServerStore.id === homeStoreId)
    : consoles.active?.home === true;
  const bucket = (sectionId: string | null) => orderedKeys.filter((key) => {
    if (!byKey.has(key)) return false;
    return (membership.get(key) ?? null) === sectionId;
  });

  const renderRow = (key: string, flat: boolean) => {
    const row = byKey.get(key);
    if (!row) return null;
    const index = orderedKeys.indexOf(key);
    const target = drag?.sectionDrop?.targetId === key;
    const targetStore = isScreenMode && row.entryId ? (storeById.get(row.entryId) ?? null) : null;
    return <UnifiedCommodoreRow key={key} rowKey={key} row={row} consoles={consoles} list={list}
      remotePage={isScreenMode ? null : (remoteDirectory.get(unifiedEntryForRow(consoles.entries, row)?.id ?? "") ?? null)}
      screenStore={targetStore}
      screenActive={isScreenMode && activeServerStore !== null && row.entryId === activeServerStore.id}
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
    {isScreenMode
      ? <ScreenMachineNotices serverStores={serverStores} activeServerStore={activeServerStore} homeStoreId={homeStoreId} layout={layout} rows={rows} />
      : <UnifiedMachineNotices consoles={consoles} machines={unified.machines} rows={rows} />}
  </>;
}

/** 통합 배치의 섹션 머리 — 이름 바꾸기·옮기기·접기·지우기를 셸 명령으로만 기록한다. */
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

/** 통합 배치의 사령관 행 — 집 행에는 칩이 없고, 다른 머신 행에는 이름 바로 오른쪽에 머신 칩이 선다. */
function UnifiedCommodoreRow({ rowKey, row, consoles, list, remotePage, screenStore, screenActive, compact, standingHome, unified, owningCommodoreId, onOpenHomeCommodore, standingMenu, dragging, dragOffsetY, dropBefore, dropAfter, onCancelPendingDrag, onPointerDragStart }: {
  readonly rowKey: string;
  readonly row: UnifiedSidebarRow;
  readonly remotePage: SidebarRemotePage | null;
  readonly screenStore: ServerStore | null;
  readonly screenActive: boolean;
  readonly consoles: ConsoleSections;
  readonly list: () => HTMLElement | null;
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
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const isScreenMode = unified.mode === "screen";
  const entry = isScreenMode ? null : unifiedEntryForRow(consoles.entries, row);
  const blocked = isScreenMode
    ? (row.status === "unreachable" || row.status === "untrusted" || row.status === "stopping")
    : rowBlocked(entry, row.status);
  // 지금 문서가 서 있는 콘솔의 행(집이든 원격이든)은 문서 안에서 연다. 같은 콘솔 안에서까지 셸 전환을 타면 문서가 다시 뜨면서 상태가 깨진다.
  const standingHere = isScreenMode ? screenActive : entry?.active === true;
  const homeHere = standingHere || (row.home && standingHome);
  // 같은 이름의 사령관이 여러 머신에 있을 때, 지금 서 있는 콘솔의 그 사령관만 현재로 밝힌다.
  const current = owningCommodoreId !== null && row.commodoreId === owningCommodoreId
    && (row.home ? standingHome : standingHere);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [menuFocusFirst, setMenuFocusFirst] = useState(false);
  const [chipCard, setChipCard] = useState<{ readonly anchor: DOMRect; readonly opener: HTMLElement } | null>(null);
  /** 카드를 연 칩을 함께 남긴다 — Escape로 닫을 때 그 칩으로 초점을 돌려준다. */
  const openChipCard = (anchor: DOMRect, opener: HTMLElement) => setChipCard({ anchor, opener });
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

  const open = (commanderId: string | null, rowEl: HTMLElement) => {
    // 서 있는 콘솔의 행은 전환 차단과 무관하게 문서 안에서 연다 — 차단 규칙은 다른 콘솔로 넘어갈 때만 본다.
    if (!homeHere && blocked) return;
    setMenu(null);
    setChipCard(null);
    if (homeHere) {
      if (commanderId !== null) {
        openCommanderConversation(row.commodoreId, commanderId);
        if (!row.commodoreId.startsWith("taskforce:")) selectBrowserSpaceForCommodore(row.commodoreId);
      } else onOpenHomeCommodore(row);
      return;
    }
    if (isScreenMode) {
      if (!screenStore || !runtime) return;
      requestServerJump(runtime.servers, screenStore, { commodoreId: row.commodoreId, commanderId });
      return;
    }
    if (!entry) return;
    const box = list();
    const top = box?.getBoundingClientRect().top ?? 0;
    const anchorY = Math.max(0, Math.round(rowEl.getBoundingClientRect().top - top));
    const scrollTop = Math.max(0, Math.round(box?.scrollTop ?? 0));
    consoles.command({
      switch: entry.id, commodore: row.commodoreId, anchorY, scrollTop, rightPanel: currentRightPanel(),
      ...(commanderId !== null ? { commander: commanderId } : {}),
    });
  };

  const look = row.look ?? { base: fallbackMongleBase(commodoreAvatarKey(row.commodoreId)), tone: null };
  const tone = look.tone !== null && isIdentityTone(look.tone) ? look.tone : null;
  const avatarState = row.run === "waiting" ? "awaiting" : row.run === "working" ? "running" : "idle";
  // 서 있는 콘솔의 행에만 기존 사령관 동작을 둔다 — 별칭 입력은 행 머리에, 나머지는 ⋯ 메뉴의 통합 이동 아래에.
  const standingRow = standingHere && standingMenu ? row : null;
  const previewText = row.preview && row.preview.length > 0 ? row.preview : t("sidebar.commodore.noConversation");
  const commanders = row.commanders ?? [];
  const moreCommanders = row.moreCommanders ?? 0;
  const dim = row.status === "unreachable";
  const renderMachineCard = () => {
    if (!chipCard || row.home) return null;
    if (isScreenMode && screenStore) {
      return <ScreenMachineCard anchor={chipCard.anchor} opener={chipCard.opener} store={screenStore} isActive={standingHere} isHome={row.home} onClose={() => setChipCard(null)} />;
    }
    return <UnifiedMachineCard anchor={chipCard.anchor} opener={chipCard.opener} row={row} entry={entry} consoles={consoles} onClose={() => setChipCard(null)} />;
  };

  if (standingRow && standingMenu) return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}`}
    data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={isScreenMode ? row.entryId : undefined}>
    {standingMenu.renderHeader(row, { accessory: !row.home && !compact ? <UnifiedMachineChip row={row} expanded={chipCard !== null} onOpenCard={openChipCard} /> : null, dragging, dropTarget: dropBefore, dragOffsetY, menuTarget: menu !== null,
      onMenu: (anchor, opener, _atCursor, focusFirst) => openMenu(anchor, opener, focusFirst),
      onPointerDragStart: (event) => onPointerDragStart(event, rowKey) })}
    {!compact ? standingMenu.renderCommanders(row) : null}
    {menu ? <UnifiedRowMenu anchor={menu} focusFirst={menuFocusFirst} opener={returnFocusRef.current} label={row.name} unified={unified} rowKey={rowKey} onClose={closeMenu} standingRow={standingRow} standingMenu={standingMenu} /> : null}
    {renderMachineCard()}
  </li>;

  const remoteSummary = remotePage?.commodores.find((item) => item.id === row.commodoreId);
  if (!homeHere && entry && remotePage && remoteSummary) return <li
    className={`side-bar-theater-section${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}${dim ? " is-unified-dim" : ""}`}
    data-theater-id={rowKey} data-commodore-id={row.commodoreId}>
    <RemoteSidebarRow row={row} console={entry.id} summary={remoteSummary} directory={remotePage} compact={compact}
      frame={{ accessory: !row.home && !compact ? <UnifiedMachineChip row={row} expanded={chipCard !== null} onOpenCard={openChipCard} /> : null, dragging, dropTarget: dropBefore, dragOffsetY, menuTarget: false, onMenu: onCancelPendingDrag, onPointerDragStart: (event) => onPointerDragStart(event, rowKey) }}
      onOpen={open} placement={(close) => <UnifiedPlacementMenu unified={unified} rowKey={rowKey} onClose={close} />} />
    {renderMachineCard()}
  </li>;

  if (compact) {
    return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dim ? " is-unified-dim" : ""}`}
      data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={isScreenMode ? row.entryId : undefined}>
      <button type="button" className="unified-compact-row" title={`${row.name}${row.home ? "" : ` · ${row.machineLabel}`}`}
        aria-label={row.name} aria-disabled={blocked && !homeHere || undefined}
        onClick={(event) => open(null, event.currentTarget)}
        onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); openMenu(new DOMRect(event.clientX, event.clientY, 0, 0), null); }}>
        <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
          <MongleAvatar base={look.base} tone={tone} role="commodore" state={avatarState} size={32} label={row.name} decorative />
        </span>
      </button>
      {menu ? <UnifiedRowMenu anchor={menu} focusFirst={menuFocusFirst} opener={null} label={row.name} unified={unified} rowKey={rowKey} onClose={closeMenu} standingRow={standingRow} standingMenu={standingMenu} /> : null}
    </li>;
  }

  return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}${dim ? " is-unified-dim" : ""}`}
    data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={isScreenMode ? row.entryId : undefined}>
    <div
      className={`side-bar-theater-header side-bar-theater-header--split is-card unified-row-head${dragging ? " side-bar-theater-header--dragging" : ""}`}
      style={dragging ? ({ "--drag-dy": `${Math.round(dragOffsetY)}px` } as CSSProperties) : undefined}
      onContextMenu={(event) => {
        if (event.target instanceof Element && event.target.closest(".unified-machine-chip, .unified-row-menu-trigger, .commander-row-glyph")) return;
        event.preventDefault();
        event.stopPropagation();
        if (longPress.claimContextMenu(event)) return;
        openMenu(new DOMRect(event.clientX, event.clientY, 0, 0), null);
      }}
      onPointerDown={(event) => {
        if (event.target instanceof Element && (event.target.closest(".unified-machine-chip, .unified-row-menu-trigger, .commander-row-glyph") || event.target.closest("button.unified-machine-chip"))) return;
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
        onClick={(event) => open(null, event.currentTarget)}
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
          <span className={row.run === "working" ? "side-bar-theater-name is-live" : "side-bar-theater-name"} onClick={(event) => open(null, event.currentTarget.closest<HTMLElement>(".side-bar-theater-header") ?? event.currentTarget)}>{row.name}</span>
          {!row.home ? <UnifiedMachineChip row={row} expanded={chipCard !== null} onOpenCard={openChipCard} /> : null}
        </span>
        <span className="side-bar-theater-sub">{previewText}</span>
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
          {commanders.map((commander) => <CommanderRosterRow key={commander.id} commodoreId={row.commodoreId} commander={commander} blocked={blocked && !homeHere}
            onOpen={(rowEl) => open(commander.id, rowEl)} localGlyphs={homeHere}
            onGlyph={homeHere ? (tab, opener) => openCommanderRowGlyphTab(commander.id, tab, opener) : undefined} />)}
        </ol>
        {moreCommanders > 0 ? <p className="side-console-more">{t("chrome.consoles.rosterMore", { count: String(moreCommanders) })}</p> : null}
      </div>
    </div> : null}
    {menu ? <UnifiedRowMenu anchor={menu} focusFirst={menuFocusFirst} opener={returnFocusRef.current} label={row.name} unified={unified} rowKey={rowKey} onClose={closeMenu} standingRow={standingRow} standingMenu={standingMenu} /> : null}
    {renderMachineCard()}
  </li>;
}

/** 다른 머신 행의 이름 옆 칩. 평상시엔 원격 표식만 두고, 칩에 올리거나 초점이 오면 머신 이름이 펼쳐진다. 이름이 길면 이름이 먼저 줄고 칩은 남는다. */
function UnifiedMachineChip({ row, expanded, onOpenCard }: {
  readonly row: UnifiedSidebarRow;
  readonly expanded: boolean;
  readonly onOpenCard: (anchor: DOMRect, opener: HTMLElement) => void;
}) {
  const t = useT();
  const tone = unifiedMachineTone(row.consoleId);
  const label = t("sidebar.unified.machineInfo", { machine: row.machineLabel });
  return <button type="button" className="unified-machine-chip"
    style={{ "--mc": `var(--id-${tone})` } as CSSProperties}
    aria-label={label}
    aria-haspopup="menu"
    // 카드가 열린 동안 칩을 펼친 채로 두어 어느 칩에서 나온 카드인지 보인다.
    aria-expanded={expanded}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      onOpenCard(event.currentTarget.getBoundingClientRect(), event.currentTarget);
    }}>
    {/* 접힌 상태에서도 머신 톤과 「다른 머신」이라는 신호만 남기는 원격 화면 글리프. 접근 이름은 aria-label이 읽는다. */}
    <svg className="unified-machine-chip-glyph" viewBox="0 0 12 12" aria-hidden="true">
      <rect x="1.2" y="1.8" width="9.6" height="6.4" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 10.4h4M6 8.2v2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
    <span className="unified-machine-chip-label">{row.machineLabel}</span>
  </button>;
}

/** 칩을 누르면 나오는 머신 카드 — 이름·주소·상태와 「이 콘솔 관리」 진입. 저장된 원격 머신은 이름 바꾸기·잊기도 옛 머리글 폼과 같은 규칙으로 여기서 든다. */
function UnifiedMachineCard({ anchor, opener, row, entry, consoles, onClose }: {
  readonly anchor: DOMRect;
  /** 카드를 연 칩 — Escape로 닫으면 초점이 여기로 돌아온다. */
  readonly opener: HTMLElement;
  readonly row: UnifiedSidebarRow;
  readonly entry: ConsoleSectionEntry | null;
  readonly consoles: ConsoleSections;
  readonly onClose: () => void;
}) {
  const t = useT();
  const status = row.status === "unreachable" ? t("chrome.hosts.unreachable")
    : row.status === "untrusted" ? t("chrome.hosts.untrusted")
    : row.status === "stopping" ? t("chrome.hosts.stopping")
    : row.status === "slow" ? t("chrome.hosts.slow")
    : row.status === "ready" ? t("sidebar.unified.connected")
    : null;
  const manageable = entry !== null && consoleSectionManageable(entry);
  // 이웃 로컬 콘솔에는 「이 콘솔 관리」만 두고, 저장된 원격 호스트에만 이름 바꾸기·잊기를 둔다.
  const remote = entry !== null && entry.kind === "remote";
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(entry?.label ?? row.machineLabel);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  return <SectionMenu anchor={anchor} focusFirst={false} opener={opener} label={row.machineLabel} onClose={onClose}>
    <div className="unified-machine-card" role="presentation">
      <b>{row.machineLabel}</b>
      <div>{row.machineAddress}{status ? ` · ${status}` : ""}</div>
      {manageable && entry ? <button type="button" className="side-console-cert"
        onClick={() => { onClose(); consoles.command({ manage: entry.id }); }}>{t("chrome.consoles.manageThis")}</button> : null}
      {remote && entry && !editing ? <button type="button" className="side-console-cert unified-machine-rename"
        aria-label={`${entry.label}: ${t("settings.remote.hosts.rename")}`} title={t("settings.remote.hosts.rename")}
        onClick={() => { setName(entry.label); setEditing(true); }}>{t("settings.remote.hosts.rename")}</button> : null}
      {remote && entry && editing ? <UnifiedMachineRenameForm inputRef={renameInputRef} entry={entry} name={name} onChange={setName} onCancel={() => setEditing(false)} onSubmit={() => { const next = name.trim(); if (!next) return; consoles.command({ rename: { id: entry.id, label: next } }); setEditing(false); }} onForget={() => { onClose(); consoles.command({ forget: entry.id }); setEditing(false); }} /> : null}
    </div>
  </SectionMenu>;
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
      {/* 빼기 전의 확인은 셸이 자기 대화상자로 묻는다 — 여기서 한 번 더 묻지 않는다. */}
      {!entry.active ? <button type="button" className="is-danger unified-machine-forget" aria-label={`${entry.label}: ${t("settings.remote.hosts.forget")}`} title={t("settings.remote.hosts.forget")} onClick={onForget}>{t("settings.remote.hosts.forget")}</button> : null}</div>
  </form>;
}

/** 행의 ⋯·우클릭 메뉴 — 어느 머신 행이든 임의 섹션에 넣는다. 셸 명령으로만 기록한다. */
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

/** 입력·초점은 기존 섹션 이동 메뉴, 배치만 창의 통합 저장소로 보낸다. */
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
 * 행이 없는 머신의 맨 아래 알림 줄 — 인증서가 바뀜, 목록 미지원 옛 콘솔, 사령관 0명, 목록을 받지 못함을 한 줄씩 보인다.
 * 전환·관리·인증서 재검토로 이어진다. 문구는 기존 chrome.consoles.*를 재사용한다.
 */
function UnifiedMachineNotices({ consoles, machines, rows }: {
  readonly consoles: ConsoleSections;
  readonly machines: readonly UnifiedSidebarMachine[];
  readonly rows: readonly UnifiedSidebarRow[];
}) {
  const t = useT();
  const withRows = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) set.add(row.consoleId);
    return set;
  }, [rows]);
  const orphans = machines.filter((machine) => !machine.home && !withRows.has(machine.consoleId));
  if (orphans.length === 0) return null;
  // 명부 첫 수신이 오기 전에는 인증서 바뀐 줄만 보인다 — 나머지는 로딩 중과 구분할 수 없다.
  const frame = consoles.rosterFrame;
  const visible = orphans.filter((machine) => machine.status === "untrusted" || (consoles.rosterCapable && frame));
  if (visible.length === 0) return null;
  return <>
    {visible.map((machine) => {
      const entry = unifiedEntryForMachine(consoles.entries, machine);
      const blocked = entry ? consoleSwitchBlocked(entry) : machine.status === "unreachable" || machine.status === "untrusted" || machine.status === "stopping";
      const roster = entry && consoles.rosterCapable ? consoles.roster(entry.id) : null;
      const untrusted = machine.status === "untrusted" || entry?.status === "untrusted";
      const note = untrusted ? t("chrome.consoles.rosterUntrusted")
        : roster === null ? t("chrome.consoles.rosterUnavailable")
        : roster.status === "unsupported" ? t("chrome.consoles.rosterUnsupported")
        : roster.status === "unavailable" ? t("chrome.consoles.rosterUnavailable")
        : t("chrome.consoles.rosterEmpty");
      const manageable = entry !== null && consoleSectionManageable(entry) && !consoles.entries.some((item) => item.home && item.status === "unreachable");
      // 행이 없어도 저장된 원격 머신은 잊을 수 있게 둔다 — 인증서가 바뀐 머신은 이 줄이 유일한 출구다.
      // 항목이 없을 때는 셸이 실어 준 창 불투명 id로 뺀다. 창이 지금 서 있는 머신은 잊지 않는다.
      const forgetId = entry ? entry.id : machine.entryId;
      const forgettable = machine.kind === "remote" && forgetId !== undefined && entry?.active !== true;
      return <li key={machine.consoleId} className="side-console-note unified-machine-notice" data-console-id={machine.consoleId} data-status={machine.status ?? undefined}>
        <p><b>{machine.label}</b>{" · "}{note}</p>
        <div className="unified-machine-notice-actions">
          {!blocked && entry ? <button type="button" className="side-console-enter" onClick={() => consoles.command({ switch: entry.id })}>{t("chrome.consoles.switchHere")}</button> : null}
          {manageable && entry ? <button type="button" className="side-console-cert" onClick={() => consoles.command({ manage: entry.id })}>{t("chrome.consoles.manage")}</button> : null}
          {untrusted ? <button type="button" className="side-console-cert" onClick={() => consoles.command({ add: true })}>{t("chrome.consoles.reviewCertificate")}</button> : null}
          {forgettable ? <button type="button" className="side-console-cert unified-machine-forget"
            aria-label={`${machine.label}: ${t("settings.remote.hosts.forget")}`} title={t("settings.remote.hosts.forget")}
            onClick={() => consoles.command({ forget: forgetId })}>{t("settings.remote.hosts.forget")}</button> : null}
        </div>
      </li>;
    })}
  </>;
}

/**
 * 새 Desktop 다중 서버 자리 기반 머신 카드 — 주소·출처를 노출하지 않고 `detail`·상태와
 * `useManagedServer(store)`의 허용 동작(`start`/`restart`/`stop`·상세 관리) 또는 원격 `rename`·`forget`·복구 동작을 둔다.
 */
function ScreenMachineCard({ anchor, opener, store, isActive, isHome, onClose }: {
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
          {shellManaged.openDetails ? (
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
          <button type="button" className="side-console-cert" onClick={() => { onClose(); openAddServerModal(); }}>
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

/**
 * 새 Desktop 다중 서버 자리 기반 무행·정지 머신 알림 줄.
 * - 멈춘 관리 서버(WSL 등): `useManagedServer(store)`의 `actions`만 노출(예: "시작"만)하고 "새 사령관"·빈 목록 안내는 숨긴다.
 * - 연결 끊긴 원격 서버(`reconnecting`): canary 042ee2884와 같이 "목록을 받지 못했어요" + 삭제 단추를 띄운다.
 * - `closed`·`unauthorized`·`incompatible`·사령관 0명 서버: 복구·전환·삭제 진입점을 제공한다.
 */
function ScreenMachineNotices({ serverStores, activeServerStore, homeStoreId, layout, rows }: {
  readonly serverStores: readonly ServerStore[];
  readonly activeServerStore: ServerStore | null;
  readonly homeStoreId: string | null;
  readonly layout: { readonly order: readonly UnifiedSidebarRef[] };
  readonly rows: readonly UnifiedSidebarRow[];
}) {
  const withRows = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) set.add(row.consoleId);
    return set;
  }, [rows]);
  const savedConsoles = useMemo(() => {
    const set = new Set<string>();
    for (const ref of layout.order) set.add(ref.consoleId);
    return set;
  }, [layout.order]);

  const effectiveHomeId = homeStoreId ?? "";
  return <>
    {serverStores.map((store) => {
      const consoleId = resolveStoreMachineId(store, effectiveHomeId);
      if (withRows.has(consoleId)) return null;
      return (
        <ScreenMachineNoticeRow
          key={store.id}
          store={store}
          consoleId={consoleId}
          hasSavedRows={savedConsoles.has(consoleId)}
          isActive={activeServerStore?.id === store.id}
          isHome={store.id === homeStoreId}
        />
      );
    })}
  </>;
}

function ScreenMachineNoticeRow({ store, consoleId, hasSavedRows, isActive, isHome }: {
  readonly store: ServerStore;
  readonly consoleId: string;
  readonly hasSavedRows: boolean;
  readonly isActive: boolean;
  readonly isHome: boolean;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const label = useSlotValue(store.connection.label);
  const connStatus = useSlotValue(store.connection.status);
  const managed = useManagedServer(store);
  const attention = useServerAttention(store);
  const manage = slots?.connections.manage ?? null;
  const shellManaged = slots?.shell.managed ?? null;
  const [confirmForget, setConfirmForget] = useState(false);
  const [busy, setBusy] = useState(false);

  // 멈췄거나 생성 불가 상태인 관리 서버(예: 멈춘 WSL)는 활성·비활성 무관하게 관리 수명 상태와 허용 동작만 노출한다.
  if (managed.isManaged && !managed.canCreate) {
    if (isHome && connStatus === "connecting" && !managed.label) return null;
    const noticeStatus = managed.lifecycle === "stopping" ? "stopping" : "unreachable";
    return (
      <li
        className="side-console-note unified-machine-notice"
        data-console-id={consoleId}
        data-server-id={store.id}
        data-status={noticeStatus}
        data-connection-status={connStatus}
        data-lifecycle={managed.lifecycle ?? undefined}
      >
        <p>
          {!isActive && runtime ? (
            <button
              type="button"
              className="unified-machine-notice-title"
              data-server-switch={store.id}
              onClick={() => runtime.servers.select(store.id)}
            >
              <b>{label}</b>
            </button>
          ) : <b>{label}</b>}
          {" · "}
          {t(managed.statusLabel)}
        </p>
        {shellManaged !== null && managed.actions.length > 0 ? (
          <div className="unified-machine-notice-actions">
            {managed.actions.map((action) => (
              <button
                key={action}
                type="button"
                className={action === "start" ? "side-console-start" : "side-console-cert"}
                onClick={() => { void shellManaged.run(store.id, action); }}
              >
                {t(managedActionLabel[action])}
              </button>
            ))}
          </div>
        ) : null}
      </li>
    );
  }

  // 지금 서 있는 일반 서버(사령관 0명)는 SideBarStarter가 안내하므로 중복 알림을 그리지 않는다.
  if (isActive) return null;

  // 집 배치에 이미 행이 있는 서버의 첫 명부 수신 중에는 빈 목록 알림을 깜빡이지 않는다.
  if (hasSavedRows && connStatus === "open" && attention.rosterStatus === "idle") return null;

  const isUntrusted = connStatus === "unauthorized";
  const isReconnecting = connStatus === "reconnecting";
  const isConnecting = connStatus === "connecting";
  const isClosed = connStatus === "closed";
  const isIncompatible = connStatus === "incompatible";
  const dataStatus = isUntrusted ? "untrusted" : connStatus === "open" ? "ready" : isConnecting ? undefined : "unreachable";

  const note = isUntrusted
    ? t("chrome.consoles.rosterUntrusted")
    : isConnecting
      ? t("screen.status.connecting")
      : isIncompatible
        ? t("screen.status.incompatible")
        : isReconnecting || isClosed
          ? t("chrome.consoles.rosterUnavailable")
          : attention.rosterStatus === "unsupported"
            ? t("chrome.consoles.rosterUnsupported")
            : attention.rosterStatus === "unavailable"
              ? t("chrome.consoles.rosterUnavailable")
              : t("chrome.consoles.rosterEmpty");

  const forgettable = manage !== null && !isHome && !managed.isManaged && !isActive;

  return <>
    <li
      className="side-console-note unified-machine-notice"
      data-console-id={consoleId}
      data-server-id={store.id}
      data-status={dataStatus}
      data-connection-status={connStatus}
      data-lifecycle={managed.lifecycle ?? undefined}
    >
      <p><b>{label}</b>{" · "}{note}</p>
      <div className="unified-machine-notice-actions">
        {!managed.isManaged && isClosed ? (
          <button type="button" className="side-console-enter" data-server-action="reconnect" onClick={() => store.reopenByUser()}>
            {t("screen.servers.reconnect")}
          </button>
        ) : null}
        {!managed.isManaged && isUntrusted && manage !== null ? (
          <button type="button" className="side-console-cert" data-server-action="repair" onClick={() => openAddServerModal()}>
            {t("screen.status.repairSubmit")}
          </button>
        ) : null}
        {!managed.isManaged && isIncompatible ? (
          <button type="button" className="side-console-enter" data-server-action="check-again" onClick={() => store.reopenByUser()}>
            {t("screen.status.checkAgain")}
          </button>
        ) : null}
        {!isReconnecting ? (
          <button
            type="button"
            className="side-console-enter"
            data-server-switch={store.id}
            onClick={() => runtime?.servers.select(store.id)}
          >
            {t("chrome.consoles.switchHere")}
          </button>
        ) : null}
        {managed.isManaged && shellManaged !== null ? <>
          {managed.actions.map((action) => (
            <button
              key={action}
              type="button"
              className={action === "start" ? "side-console-start" : "side-console-cert"}
              onClick={() => { void shellManaged.run(store.id, action); }}
            >
              {t(managedActionLabel[action])}
            </button>
          ))}
          {shellManaged.openDetails ? (
            <button type="button" className="side-console-cert" onClick={() => shellManaged.openDetails?.(store.id)}>
              {t("chrome.consoles.manage")}
            </button>
          ) : null}
        </> : null}
        {forgettable ? (
          <button
            type="button"
            className="side-console-cert unified-machine-forget"
            aria-label={`${label}: ${t("settings.remote.hosts.forget")}`}
            title={t("settings.remote.hosts.forget")}
            onClick={() => setConfirmForget(true)}
          >
            {t("settings.remote.hosts.forget")}
          </button>
        ) : null}
      </div>
    </li>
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
          void manage.forget(store.id).finally(() => { setBusy(false); setConfirmForget(false); });
        }}
      />
    ) : null}
  </>;
}
