import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { plainRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { popupSurfaces } from "@fleet-console/ui/popup-layer";
import type { CompanionSidePanelOwner, CompanionSideTalkTarget, ScreenWindowHost } from "../../../../slots/index.js";
import { AdmiralActivityPanel } from "../../../../features/admiral/client/admiral-activity-panel.js";
import { waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { AdmiralNavigationContext, type AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { openAdmiralRailOverview, useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { CommodoreObjectivePanel } from "../../../../features/commodore/client/commodore-objective-panel.js";
import { clampUnit } from "../../../../features/commodore/client/commodore-objective-panel-spring.js";
import { setExpandedObjective } from "../../../../features/commodore/client/commodore-objective-panel-store.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../../../features/commodore/client/commodore-panel-host.js";
import { PanelFadeSwitch } from "../../../../features/commodore/client/panel-fade.js";
import { TaskforceActivityPanel } from "../../../../features/commodore/client/taskforce/taskforce-activity-panel.js";
import { closeStageView, openStageView, useActiveStageViewId } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import { InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workbench/client/conversation/in-place-navigation.js";
import { ColumnSplitDivider, useColumnSplitWidth } from "../chrome/pane/column-split-divider.js";
import type { ColumnSplitWidthSpec } from "../chrome/pane/column-split-width.js";
import { closeUnifiedViewer, useViewerSeat } from "../chrome/media-viewer/unified-media-viewer-store.js";
import { closeSettingsModal, openSettingsModal, useSettingsModal } from "../../../../features/settings/client/settings-door.js";
import { useConsoleLocale, useT } from "../i18n/index.js";
import { findFleetObjective } from "../integration/fleet-read.js";
import { findServer, isFleetMachine, subscribeFleet, useFleetLead, useFleetMachines } from "../runtime/fleet.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { DESKTOP_CHAT_WIDTH_KEY, DESKTOP_PANEL_WIDTH_KEY } from "../runtime/screen-storage.js";
import { ConversationPresenceSurface, useOptionalScreenStorage, useScreenSlots } from "../runtime/screen-context.js";
import { createGlide } from "./desktop-glide.js";
import { openInConsole, requestDesktopSide, sideOwnerKey, useDesktopSideRequest, type DesktopLeftView } from "./desktop-side-requests.js";
import { DesktopSideTalk, type DesktopTalkNavigation, type DesktopTalkRequest } from "./desktop-side-talk.js";
import { WindowChatContext } from "./window-chat-context.js";
import "./companion-chat.css";
import "./desktop-side-panel.css";

/** 두 칸 옆에 남겨 두는 뒤 화면. 왼쪽 칸이 최소 폭으로도 이만큼 남기지 못하면 오른쪽 칸을 덮는다. */
const BEHIND_WIDTH = 240;
/** 왼쪽 칸. 사람이 끌어 정하고, 좁은 화면에서는 맞춰 줄인다. */
const LEFT_WIDTH_SPEC: ColumnSplitWidthSpec = {
  storageKey: DESKTOP_CHAT_WIDTH_KEY,
  defaultWidthPx: 560,
  minWidthPx: 360,
  leadingMinWidthPx: BEHIND_WIDTH,
  chromeWidthPx: 0,
};
/** 숨어 있던 창이 화면에 오르기를 기다리는 한도. 먼저 움직이면 나오는 앞부분이 보이지 않는다. */
const SHOW_LIMIT_MS = 400;
/** 입력창에서 펼친 목록과 메뉴, 떠 있는 상세. 열려 있으면 Esc는 그것들의 몫이다. */
const OPEN_LISTS = ".fc-unified-deck, .fc-composer-menu, .context-rail-fly, .avatar-context-surface:not([inert]), .companion-partner-list[data-open], [data-modal-open=\"true\"]";
const NO_TALK: DesktopTalkRequest = { seq: 0 };

/** 주인과 말하는 자리. 꺼낸 단체방이 주인이면 그 방이다. */
const homeView = ({ commodoreId }: CompanionSidePanelOwner): DesktopLeftView => {
  const roomId = roomOf(commodoreId);
  return roomId === null ? { kind: "talk" } : { kind: "room", id: roomId };
};
const isHome = (view: DesktopLeftView | null, home: DesktopLeftView): boolean =>
  view?.kind === home.kind && (view.kind !== "room" || home.kind !== "room" || view.id === home.id);
function roomOf(ownerId: string | undefined): string | null {
  const id = ownerId === undefined ? undefined : plainRowId(ownerId);
  return id === undefined || id === ownerId ? null : id;
}

/** 바탕화면 오른쪽 끝의 두 칸. 오른쪽은 그 사람의 일이고, 왼쪽은 지금 읽고 말하는 것 하나다. 안은 콘솔의 것 그대로이고, 여기서는 바탕과 자리, 나오고 물러나는 움직임, 닫는 규칙만 맡는다. */
export function DesktopSidePanel() {
  const chat = useContext(WindowChatContext);
  if (!chat?.sideRoot || !chat.host.onSidePanel) return null;
  return <SidePanelSlot owner={chat.sidePanel} talk={chat.sideTalk} root={chat.sideRoot} popupRoot={chat.sidePopupRoot} host={chat.host} veiled={chat.veiled} suspended={chat.deck} onShape={chat.host.onSidePanel} />;
}

interface SlotProps {
  readonly veiled: boolean;
  readonly owner: CompanionSidePanelOwner | null;
  readonly talk: CompanionSideTalkTarget | null;
  readonly root: HTMLElement;
  readonly popupRoot: HTMLElement | null;
  readonly host: ScreenWindowHost;
  /** 갑판이 화면을 쓰거나 화면이 다른 함대를 보는 동안 물러나 있는다. 닫힌 것은 아니다. */
  readonly suspended: boolean;
  readonly onShape: NonNullable<ScreenWindowHost["onSidePanel"]>;
}

function SidePanelSlot(props: SlotProps) {
  const { owner } = props;
  const readElsewhere = (): boolean => {
    const server = owner?.connectionId ? findServer(owner.connectionId) : null;
    return server !== null && !isFleetMachine(server);
  };
  const elsewhere = useSyncExternalStore(subscribeFleet, readElsewhere, readElsewhere);
  // 닫혀도 다 물러날 때까지 보던 것을 그대로 둔다.
  const [shown, setShown] = useState<CompanionSidePanelOwner | null>(null);
  if (owner && owner !== shown) setShown(owner);
  const onGone = useCallback(() => setShown(null), []);
  return shown ? createPortal(<SidePanel {...props} shown={shown} open={owner !== null && !props.suspended && !elsewhere} onGone={onGone} />, props.root) : null;
}

type SidePanelProps = SlotProps & {
  readonly shown: CompanionSidePanelOwner;
  readonly open: boolean;
  readonly onGone: () => void;
};

function SidePanel({ owner, shown, talk, open, veiled, root, popupRoot, host, onShape, onGone }: SidePanelProps) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const t = useT();
  const lead = useFleetLead();
  const machines = useFleetMachines();
  const admiral = useAdmiralSettled();
  const { shell } = useScreenSlots();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const leftRef = useRef<HTMLDivElement | null>(null);
  const curtainRef = useRef<HTMLDivElement | null>(null);
  const edgeRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [panelWidth, setPanelWidth] = useState(0);
  const areaWidth = useSyncExternalStore(subscribeWidth, readWidth);
  const key = sideOwnerKey(shown);
  const roomId = roomOf(shown.commodoreId);
  /** 오른쪽 칸의 주인인 사령관. 제독이나 단체방이면 없다. */
  const ownerId = roomId === null ? shown.commodoreId : undefined;

  // ── 왼쪽 칸에 무엇이 서 있나 ──
  /** 콘솔이 고른 대화와는 따로다. */
  const [view, setView] = useState<DesktopLeftView | null>(null);
  /** 접히는 동안 남겨 둔 것. */
  const [heldView, setHeldView] = useState<DesktopLeftView | null>(null);
  if (view && view !== heldView) setHeldView(view);
  const [leftOwner, setLeftOwner] = useState(key);
  if (leftOwner !== key) {
    setLeftOwner(key);
    // 지휘관 대화는 앞 주인의 상세에서 편 것이다. 사람과의 대화는 새 주인을 따라가고, 단체방은 그대로 읽는다.
    if (view?.kind === "commander") setView(null);
    else if (view?.kind === "talk") setView(homeView(shown));
  }
  const [request, setRequest] = useState(NO_TALK);
  const [heardTalk, setHeardTalk] = useState(0);
  if (talk && talk.seq !== heardTalk) {
    setHeardTalk(talk.seq);
    setRequest(talk);
    setView((current) => isHome(current, homeView(shown)) ? current : homeView(shown));
  }
  const showTalk = useCallback((quiet = false) => {
    // 창이 센 번호와 겹치지 않게 음수로 센다.
    setRequest((current) => ({ seq: Math.min(0, current.seq) - 1, ...(quiet ? { quiet } : {}) }));
    setView((current) => isHome(current, homeView(shown)) ? current : homeView(shown));
  }, [shown]);
  const [detail, setDetail] = useState<{ readonly objectiveId: string; readonly nonce: number } | null>(null);
  const expand = useCallback((objectiveId: string) => {
    if (ownerId) setExpandedObjective(ownerId, objectiveId);
    else setDetail((current) => ({ objectiveId, nonce: (current?.nonce ?? 0) + 1 }));
  }, [ownerId]);

  const asked = useDesktopSideRequest();
  const heardAsk = useRef(0);
  useLayoutEffect(() => {
    if (!asked || !owner || heardAsk.current === asked.nonce || sideOwnerKey(asked.owner) !== key) return;
    heardAsk.current = asked.nonce;
    if (asked.detail) expand(asked.detail);
    if (asked.left?.kind === "talk") showTalk();
    else if (asked.left) setView(asked.left);
  }, [asked, expand, key, owner, showTalk]);

  /** 결과는 대화 위에 서고, 닫으면 그 밑의 대화로 돌아간다. */
  const { viewing, seatRef } = useViewerSeat(root);
  const viewsFile = open && viewing;
  const closeLeft = useCallback(() => {
    if (viewing) closeUnifiedViewer();
    else setView(null);
  }, [viewing]);
  useEffect(() => { if (!open && viewing) closeUnifiedViewer(); }, [open, viewing]);

  // 왼쪽 칸에서 누구와 말하는지 알린다. 거기서 읽는 답은 캐릭터 곁에 다시 뜨지 않는다.
  const talking = open && isHome(view, homeView(shown));
  const toldTalking = useRef<string | null>(null);
  useEffect(() => {
    const next = talking ? key : null;
    if (toldTalking.current === next) return;
    toldTalking.current = next;
    const { connectionId, commodoreId } = shown;
    onShape({ rects: [], width: 0, talking: next === null ? null : connectionId && commodoreId ? { commodore: { connectionId, commodoreId } } : {} });
  }, [key, onShape, shown, talking]);

  // ── 자리와 움직임 ──
  const covers = panelWidth > 0 && areaWidth - panelWidth - LEFT_WIDTH_SPEC.minWidthPx < BEHIND_WIDTH;
  const leftSplit = useColumnSplitWidth({
    spec: LEFT_WIDTH_SPEC,
    widthStorage: useOptionalScreenStorage()?.device ?? null,
    containerWidth: covers ? areaWidth : areaWidth - panelWidth,
    active: open,
    splitRef: leftRef,
  });
  const leftWidth = leftSplit.effectiveWidth;
  const leftOpen = view !== null || viewsFile;
  const geometry = useRef({ panelWidth, covers, leftWidth });
  geometry.current = { panelWidth, covers, leftWidth };
  const latest = useRef({ onShape, onGone, owner, open, leftOpen });
  latest.current = { onShape, onGone, owner, open, leftOpen };
  /** 선을 끄는 동안. 놓을 때까지 누를 수 있는 자리를 넓게 두고, 캐릭터도 놓은 뒤에 비킨다. */
  const [resizing, setResizing] = useState(false);
  const resizingRef = useRef(false);
  resizingRef.current = resizing;
  useEffect(() => {
    if (!resizing) return undefined;
    const end = (): void => setResizing(false);
    for (const type of ["pointerup", "pointercancel", "blur"]) globalThis.addEventListener(type, end);
    return () => { for (const type of ["pointerup", "pointercancel", "blur"]) globalThis.removeEventListener(type, end); };
  }, [resizing]);
  const told = useRef({ widest: 0, width: 0, text: "" });
  const [glides] = useState(() => {
    const settled = (): void => settleRef.current();
    return {
      panel: createGlide([{
        element: () => boxRef.current,
        at: (value) => ({
          transform: value === 1 ? "none" : `translate3d(${(1 - value) * (geometry.current.panelWidth + 24)}px, 0, 0)`,
          opacity: clampUnit(value * 3.3),
        }),
      }], { surface: () => boxRef.current, onSettled: settled }),
      // 칸은 오른쪽 칸 뒤에서 드러난다. 칸과 속을 반대로 옮겨, 드러나는 동안 글은 제자리에 있다. 값은 칸의 폭 가운데 드러난 몫이다.
      left: createGlide([
        { element: () => leftRef.current, at: (value) => ({ transform: `translate3d(${(1 - value) * geometry.current.leftWidth}px, 0, 0)`, opacity: 1 }) },
        { element: () => curtainRef.current, at: (value) => ({ transform: `translate3d(${(value - 1) * geometry.current.leftWidth}px, 0, 0)` }) },
        { element: () => edgeRef.current, at: (value) => ({ transform: `translate3d(${-value * geometry.current.leftWidth}px, 0, 0)` }) },
      ], { surface: () => leftRef.current, onSettled: settled }),
    };
  });
  useEffect(() => () => { glides.panel.dispose(); glides.left.dispose(); }, [glides]);

  /** 누를 수 있는 자리를 알린다. Windows는 창 모양 밖의 그림을 자르므로, 움직이는 동안에는 지나온 자리와 도착할 자리를 모두 넣는다. */
  const tell = useCallback((gone = false) => {
    const { panelWidth: wide, covers: over, leftWidth: whole } = geometry.current;
    const across = (left: number): number => over ? Math.max(wide, left) : wide + left;
    const { open: opens, leftOpen: left } = latest.current;
    // 창이 화면에 오르기를 기다리는 동안 설 자리를 먼저 알린다. 그 밑에 선 캐릭터가 패널보다 먼저 비킨다.
    const settled = opens && wide > 0 ? across(left ? whole : 0) : 0;
    const moving = glides.panel.moving() || glides.left.moving();
    told.current.widest = moving ? Math.max(told.current.widest, settled, across(glides.left.value() * whole)) : settled;
    const held = resizingRef.current && opens;
    if (!held) told.current.width = settled;
    const zoom = host.getZoomFactor?.() ?? 1;
    const dip = (x0: number, y0: number, right: number, bottom: number): CompanionBounds[] => {
      const x = Math.max(0, Math.floor(x0 * zoom));
      const y = Math.max(0, Math.floor(y0 * zoom));
      const width = Math.ceil(right * zoom) - x;
      const height = Math.ceil(bottom * zoom) - y;
      return width > 0 && height > 0 ? [{ x, y, width, height }] : [];
    };
    const area = root.getBoundingClientRect();
    const reach = held ? area.width : told.current.widest;
    const rects = gone ? [] : [
      ...reach > 0 ? dip(area.width - reach, 0, area.width, area.height) : [],
      ...popupSurfaces(popupRoot).flatMap((element) => {
        const { left: x, top, right, bottom } = element.getBoundingClientRect();
        return dip(x, top, Math.min(right, area.width), Math.min(bottom, area.height));
      }),
    ];
    const shape = { rects, width: Math.round(told.current.width * zoom), ...(gone ? { gone: true as const } : {}) };
    const text = JSON.stringify(shape);
    if (text === told.current.text) return;
    told.current.text = text;
    latest.current.onShape(shape);
  }, [glides, host, popupRoot, root]);

  const settleRef = useRef<() => void>(() => undefined);
  settleRef.current = () => {
    if (glides.panel.moving() || glides.left.moving()) return;
    if (glides.left.target() === 0 && view === null) setHeldView(null);
    const hidden = glides.panel.target() === 0;
    const gone = hidden && latest.current.owner === null;
    tell(gone);
    if (gone) latest.current.onGone();
  };

  /** 선을 끌어 정했지만 아직 그려지지 않은 패널의 폭. 그전에 잰 옛 폭이 새 폭을 덮으면 두 칸의 합이 어긋난다. */
  const askedWidth = useRef<number | null>(null);
  useEffect(() => { askedWidth.current = null; }, [areaWidth, resizing]);
  // 패널의 폭은 콘솔에서처럼 사람이 끌어 정한다. 여기서는 재기만 한다.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => {
      const layer = panel.querySelector<HTMLElement>('.panel-fade-layer[data-hidden="false"] [data-objective-panel-split]');
      const width = layer?.offsetWidth ?? 0;
      if (width === 0 || (askedWidth.current !== null && askedWidth.current !== width)) return;
      askedWidth.current = null;
      setPanelWidth(width);
    };
    const sizes = new ResizeObserver(measure);
    const watch = (): void => {
      sizes.disconnect();
      for (const split of panel.querySelectorAll("[data-objective-panel-split]")) sizes.observe(split);
      measure();
    };
    const changes = new MutationObserver(watch);
    changes.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-hidden"] });
    watch();
    return () => {
      changes.disconnect();
      sizes.disconnect();
    };
  }, []);

  // 안쪽이 다 그려지고 창이 화면에 오른 뒤에 나온다. 닫는 것은 기다리지 않는다.
  const ready = panelWidth > 0;
  useLayoutEffect(() => {
    const { panel, left } = glides;
    if (!open) {
      if (panel.target() === 0 && !panel.moving()) {
        settleRef.current();
        return undefined;
      }
      left.to(0);
      panel.to(0);
      tell();
      return undefined;
    }
    if (!ready || panel.target() === 1) return undefined;
    const start = (): void => {
      left.to(latest.current.leftOpen ? 1 : 0);
      panel.to(1);
      tell();
    };
    if (panel.moving()) {
      start();
      return undefined;
    }
    if (latest.current.leftOpen) left.place(1);
    panel.prime(1);
    tell();
    // 가린 창이 드러나면 이 자리로 다시 온다.
    return veiled ? undefined : waitPresentedThen(document.body, start, SHOW_LIMIT_MS);
  }, [glides, open, owner, ready, tell, veiled]);

  useLayoutEffect(() => {
    if (glides.panel.target() === 0) return undefined;
    // 새로 여는 칸은 안쪽이 그려진 뒤에 드러난다. 이미 서 있으면 바로 접는다.
    const start = (): void => {
      glides.left.to(leftOpen ? 1 : 0);
      tell();
    };
    if (leftOpen && glides.left.target() === 0 && !glides.left.moving()) {
      glides.left.prime(1);
      tell();
      return waitPresentedThen(document.body, start, SHOW_LIMIT_MS);
    }
    start();
    return undefined;
  }, [glides, leftOpen, tell]);

  // 폭을 끌거나 메뉴를 펼치면 누를 수 있는 자리가 바뀐다.
  useLayoutEffect(() => {
    glides.panel.refresh();
    glides.left.refresh();
    if (glides.panel.target() === 1) tell();
  }, [areaWidth, covers, glides, leftWidth, panelWidth, resizing, tell]);
  useEffect(() => {
    if (!open) return undefined;
    let frame = 0;
    const later = (): void => { frame ||= requestAnimationFrame(() => { frame = 0; if (glides.panel.target() === 1) tell(); }); };
    const popups = new MutationObserver(later);
    if (popupRoot) popups.observe(popupRoot, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
    globalThis.addEventListener("resize", later);
    return () => {
      popups.disconnect();
      globalThis.removeEventListener("resize", later);
      cancelAnimationFrame(frame);
    };
  }, [glides, open, popupRoot, tell]);

  // ── 닫는 규칙 ──
  const close = useCallback(() => onShape({ rects: [], width: 0, close: true }), [onShape]);
  useEffect(() => {
    if (!open) return undefined;
    // 패널보다 먼저 듣는다. 목록에서 누른 Esc가 패널을 닫지 않게 하고, 펴 둔 왼쪽 칸부터 접는다.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (!boxRef.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      if ((popupRoot?.childElementCount ?? 0) > 0 || boxRef.current?.querySelector(OPEN_LISTS)) return;
      // 결과는 확대와 편집을 먼저 물리고 스스로 닫힌다.
      if (document.activeElement?.closest(".media-viewer")) return;
      const list = panelRef.current?.querySelector('.panel-fade-layer[data-hidden="false"] [data-panel-mode="list"]');
      if (!leftOpen && !list) return;
      event.preventDefault();
      event.stopPropagation();
      if (leftOpen) closeLeft();
    };
    globalThis.addEventListener("keydown", onKeyDown, true);
    return () => globalThis.removeEventListener("keydown", onKeyDown, true);
  }, [closeLeft, leftOpen, open, popupRoot]);
  const readsCommander = view?.kind === "commander";
  useEffect(() => {
    const panel = panelRef.current;
    if ((!readsCommander && !viewsFile) || !panel) return undefined;
    // 상세에서 목록으로 돌아가면 그 상세에서 편 대화와 결과도 접는다.
    const changes = new MutationObserver(() => {
      if (!panel.querySelector('.panel-fade-layer[data-hidden="false"] [data-panel-mode="list"]')) return;
      if (readsCommander) setView(null);
      if (viewsFile) closeUnifiedViewer();
    });
    changes.observe(panel, { subtree: true, attributes: true, attributeFilter: ["data-panel-mode"] });
    return () => changes.disconnect();
  }, [readsCommander, viewsFile]);

  // ── 두 칸 사이를 오가는 길 ──
  const toggleCommander = useCallback((objectiveId: string) => {
    if (viewing) closeUnifiedViewer();
    setView((current) => current?.kind === "commander" && current.objectiveId === objectiveId && !viewing ? null : { kind: "commander", objectiveId });
  }, [viewing]);
  const openPerson = useCallback((commodoreId: string | null) => {
    if (viewing) closeUnifiedViewer();
    const server = commodoreId === null ? null : serverOfCommodore(commodoreId) ?? lead;
    if ((commodoreId ?? "admiral") === key) showTalk();
    else requestDesktopSide(host, {
      owner: { connectionId: server?.id ?? lead?.id ?? null, ...(commodoreId === null ? {} : { commodoreId }) },
      left: { kind: "talk" },
    });
  }, [host, key, lead, showTalk, viewing]);
  const openRoom = useCallback((id: string, seq?: number) => {
    if (viewing) closeUnifiedViewer();
    setView({ kind: "room", id, seq });
  }, [viewing]);
  const openDetail = useCallback((objectiveId: string) => {
    const found = findFleetObjective(objectiveId);
    const commodoreId = found?.item.commodoreId;
    // 단체방의 일에는 그 방에서 나온 목표만 있다. 고른 목표는 그것을 맡은 사령관의 칸에서 펼친다.
    if (commodoreId && commodoreId !== ownerId && (ownerId || roomId !== null)) requestDesktopSide(host, { owner: { connectionId: found.server.id, commodoreId }, detail: objectiveId });
    else if (roomId === null) expand(objectiveId);
  }, [expand, host, ownerId, roomId]);
  const talkNavigation = useMemo<DesktopTalkNavigation>(() => ({ openPerson, openRoom, openDetail, closeLeft }), [closeLeft, openDetail, openPerson, openRoom]);
  const companion = shell.companion;
  const here = useMemo<InPlaceNavigation>(() => ({
    openObjective: toggleCommander,
    openObjectiveDetail: ({ objectiveId }) => openDetail(objectiveId),
    openCommodore: openPerson,
    openTaskforce: openRoom,
  }), [openDetail, openPerson, openRoom, toggleCommander]);
  const navigation = useMemo<AdmiralNavigationOverrides>(() => ({
    openObjective: toggleCommander,
    openCommodore: (id) => openPerson(id),
    openTaskforce: (id) => openRoom(id),
    openOperation: (taskId) => openAdmiralRailOverview(true, taskId),
    openPlanning: () => host.onTalk({ type: "planning", on: true }),
  }), [host, openPerson, openRoom, toggleCommander]);
  // 가운데 선은 두 칸이 자리를 나누는 선이다. 두 폭을 한 번에 바꿔 전체 폭과 왼쪽 끝이 움직이지 않는다.
  const shares = leftOpen && !covers;
  const bothWidth = panelWidth + leftWidth;
  const resizeLeft = useRef(leftSplit.resizeTo);
  resizeLeft.current = leftSplit.resizeTo;
  const share = useMemo<CommodorePanelHost["share"]>(() => shares ? {
    maxWidth: bothWidth - LEFT_WIDTH_SPEC.minWidthPx,
    onResize: (width) => {
      askedWidth.current = width;
      setPanelWidth(width);
      resizeLeft.current(bothWidth - width);
    },
  } : undefined, [bothWidth, shares]);
  const panelHost = useMemo<CommodorePanelHost>(() => ({
    share,
    open: true,
    setOpen: (next) => { if (!next) close(); },
    // 덮는 서랍은 목표를 열 때 스스로 닫히고 바깥을 막는다. 언제나 나란히 세운다.
    isDrawer: false,
    dockStageWidth: areaWidth,
    areaWidth,
    widthKey: DESKTOP_PANEL_WIDTH_KEY,
    openObjective: toggleCommander,
    openCommodore: openPerson,
    openFlow: (searchQuery) => {
      void companion?.openFlow?.({ ...(shown.connectionId ? { connectionId: shown.connectionId } : {}), ...(ownerId ? { commodoreId: ownerId } : {}), searchQuery }).catch(() => undefined);
    },
    detail,
  }), [areaWidth, close, companion, detail, openPerson, ownerId, share, shown, toggleCommander]);

  // 「결정」과 「채팅에서 보고 보기」는 누른 곳 바로 왼쪽의 제독 대화에서 이어진다.
  const { requestedAsk, requestedReport } = admiral;
  const heard = useRef({ ask: requestedAsk?.nonce ?? 0, report: requestedReport?.nonce ?? 0 });
  useEffect(() => {
    const ask = requestedAsk?.nonce ?? 0;
    const report = requestedReport?.nonce ?? heard.current.report;
    const before = heard.current;
    heard.current = { ask, report };
    if (!open || shown.commodoreId || (ask === before.ask && report === before.report)) return;
    // 그 자리로 옮기는 일은 대화가 한다. 입력창으로 초점을 옮기지 않는다.
    showTalk(true);
    if (viewing) closeUnifiedViewer();
  }, [open, requestedAsk, requestedReport, showTalk, shown.commodoreId, viewing]);

  // 로그인처럼 콘솔의 모델 화면이나 설정에서 하는 일은 여기에 세울 자리가 없다. 콘솔을 그 화면으로 연다.
  const stageView = useActiveStageViewId();
  const settings = useSettingsModal();
  const before = useRef({ stageView, settings });
  useEffect(() => {
    const was = before.current;
    before.current = { stageView, settings };
    // 콘솔에서 열어 둔 채 닫은 화면은 새로 고른 것이 아니다.
    if (!open || !(stageView !== null && stageView !== was.stageView) && !(settings.open && !was.settings.open)) return;
    closeStageView();
    closeSettingsModal();
    openInConsole(host, () => {
      if (stageView !== null) openStageView(stageView);
      else openSettingsModal(settings.section);
    });
  }, [host, open, settings, stageView]);

  const readOwner = useCallback(() => shown.commodoreId
    ? serverOfCommodore(ownerId ?? "") ?? machines.find(({ id }) => id === shown.connectionId) ?? null
    : lead, [lead, machines, ownerId, shown]);
  const machine = useSyncExternalStore(subscribeCommodoreList, readOwner, readOwner);
  const label = language === "ko" ? "바탕화면 옆 패널" : "Desktop side panel";
  const closeLabel = t("common.close");

  return (
    <ConversationPresenceSurface.Provider value={open ? "companion" : null}>
      <InPlaceNavigationContext.Provider value={here}>
        <AdmiralNavigationContext.Provider value={navigation}>
          <CommodorePanelHostContext.Provider value={panelHost}>
            <div
              ref={boxRef}
              className="desktop-side-panel"
              role="complementary"
              aria-label={label}
              inert={!open || undefined}
              data-testid="desktop-side-panel"
              data-owner={key}
              data-left={viewsFile ? "file" : view?.kind}
              data-covers={covers || undefined}
              style={{ visibility: "hidden", width: panelWidth || undefined, "--desktop-left-width": `${leftWidth}px` } as React.CSSProperties}
              onPointerDownCapture={(event) => { if (event.button === 0 && event.target instanceof Element && event.target.closest(".column-split-divider")) setResizing(true); }}
            >
              <div ref={edgeRef} className="desktop-side-edge" aria-hidden="true" />
              <div ref={leftRef} className="desktop-side-left" inert={!leftOpen || undefined} style={{ visibility: "hidden" }}>
                <div ref={curtainRef} className="desktop-side-curtain">
                  <div className="desktop-side-chat" data-behind={viewsFile || undefined} inert={viewsFile || undefined}>
                    {heldView ? <DesktopSideTalk view={heldView} commodoreId={ownerId ?? null} request={request} language={language} visible={open && view !== null && !viewsFile} navigation={talkNavigation} /> : null}
                    <button type="button" className="commodore-objective-panel-close-btn desktop-side-close" aria-label={closeLabel} title={closeLabel} data-testid="desktop-side-left-close" onClick={closeLeft}>
                      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
                    </button>
                  </div>
                  <div ref={seatRef} className="desktop-side-file" />
                </div>
                <ColumnSplitDivider label={language === "ko" ? "채팅 폭 조절" : "Resize chat"} split={leftSplit} className="desktop-side-left-divider" />
              </div>
              <div ref={panelRef} className="desktop-side-owner">
                <PanelFadeSwitch>
                  <MachineScope key={key} machine={machine}>
                    {roomId !== null
                      ? <TaskforceActivityPanel id={roomId} language={language} />
                      : ownerId
                      ? <CommodoreObjectivePanel commodoreId={ownerId} theaterId={null} language={language} />
                      : <AdmiralActivityPanel language={language} />}
                  </MachineScope>
                </PanelFadeSwitch>
              </div>
            </div>
          </CommodorePanelHostContext.Provider>
        </AdmiralNavigationContext.Provider>
      </InPlaceNavigationContext.Provider>
    </ConversationPresenceSurface.Provider>
  );
}

const readWidth = (): number => globalThis.innerWidth;
function subscribeWidth(notify: () => void): () => void {
  globalThis.addEventListener("resize", notify);
  return () => globalThis.removeEventListener("resize", notify);
}
