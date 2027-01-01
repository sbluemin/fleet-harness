import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { plainRowId, taskforceRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { popupSurfaces, usePopupLayer } from "@fleet-console/ui/popup-layer";
import type { CompanionDeskAsk, CompanionDeskPerson, CompanionDeskPins, CompanionDeskView, ScreenWindowHost } from "../../../../slots/index.js";
import { waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { AdmiralNavigationContext, type AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { focusAdmiralReport, openAdmiralRailOverview, useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { COMMODORE_SURFACE_ID, openCommodoreConversation, revealCommodoreTurn } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { clampUnit } from "../../../../features/commodore/client/commodore-objective-panel-spring.js";
import { setExpandedObjective } from "../../../../features/commodore/client/commodore-objective-panel-store.js";
import { CommodorePanelHostContext, CommodorePanelSeatContext, type CommodorePanelHost, type CommodorePanelSeat } from "../../../../features/commodore/client/commodore-panel-host.js";
import { useCommodore } from "../../../../features/commodore/client/commodore-state.js";
import { PanelFadeSwitch } from "../../../../features/commodore/client/panel-fade.js";
import { openTaskforce, TASKFORCE_SURFACE_ID } from "../../../../features/commodore/client/taskforce/nav.js";
import { taskforceServer } from "../../../../features/commodore/client/taskforce/state.js";
import { closeCommandBoard, isCommandBoardOpen, subscribeCommandBoard, useCommandBoardOpen } from "../../../../features/flow/client/command-board-store.js";
import { openCommanderConversation } from "../../../../features/objectives/client/commanders/commander-navigation.js";
import { openObjectiveDetail } from "../../../../features/objectives/client/unified-detail-nav.js";
import { getSettingsModalSnapshot, subscribeSettingsModal, useSettingsModal } from "../../../../features/settings/client/settings-door.js";
import { getConversationSurface, subscribeConversationSurface, useConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workbench/client/conversation/in-place-navigation.js";
import { OwnerPanel, type PanelOwner } from "../../../../features/workbench/client/conversation/owner-panel.js";
import { selectAdmiral, showConsoleChat } from "../../../../features/workbench/client/conversation/show-console-chat.js";
import { getActiveStageViewId, subscribeStageView, useActiveStageViewId } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import { SideBarBackdropContext, useSideBarState } from "../../../../features/workbench/client/sidebar/objective-records-side-bar-store.js";
import { useOpenObjective } from "../../../../features/workbench/client/sidebar/open-objective.js";
import { closeUnifiedViewer, getUnifiedViewerState, subscribeUnifiedViewer } from "../chrome/media-viewer/unified-media-viewer-store.js";
import { useConsoleLocale, useT } from "../i18n/index.js";
import { useFeatureRegistry } from "../integration/feature-registry.js";
import { findFleetObjective } from "../integration/fleet-read.js";
import { getChromeState, subscribeChromeState } from "../integration/store.js";
import { useFleetLead } from "../runtime/fleet.js";
import { usesAppleCommandKey } from "../runtime/keyboard-convention.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { DESKTOP_CENTER_SIZE_KEY, DESKTOP_PANEL_WIDTH_KEY } from "../runtime/screen-storage.js";
import { ConversationPresenceSurface, useOptionalScreenStorage } from "../runtime/screen-context.js";
import { DeskContext, publishDeskPageRoot, type DeskControls, type DeskOpen } from "./console-desk-context.js";
import { DeskEdge, type DeskSide } from "./console-desk-edge.js";
import { centerFits, DESK_EDGE, keepCenter, placeCenter, readDeskWanted, scaleCenter, type DeskCenter } from "./console-desk-layout.js";
import { createGlide, type Glide } from "./desktop-glide.js";
import { WindowChatContext } from "./window-chat-context.js";
import "./console-desk.css";

const CLOSED: DeskOpen = { left: false, center: false, right: false };
/** 사람이 고정을 바꾸기 전의 값. */
const PINS: CompanionDeskPins = { left: true, center: false, right: true };
const DESK_SIDES: readonly DeskSide[] = ["left", "center", "right"];
const ADMIRAL: PanelOwner = { commodoreId: null, taskforceId: null };
/** 오른쪽 칸을 재기 전에 어림하는 폭. */
const RIGHT_WIDTH = 388;
/** 숨어 있던 창이 화면에 오르기를 기다리는 한도. 먼저 움직이면 나오는 앞부분이 보이지 않는다. */
const SHOW_LIMIT_MS = 400;
/** 가운데 칸이 나오고 돌아가는 점의 크기. 제독 곁 칩의 지름이다. */
const ORIGIN_SIZE = 26;
/** 옆 칸이 접히거나 화면이 바뀌어 가운데 칸이 옮겨 서는 시간. */
const SHIFT_MS = 260;
/** 끄는 변과 모서리. 값은 가운데에서 그쪽으로 가는 방향이다. */
const SIDES = [[0, -1, "n"], [1, 0, "e"], [0, 1, "s"], [-1, 0, "w"], [1, -1, "ne"], [1, 1, "se"], [-1, 1, "sw"], [-1, -1, "nw"]] as const;
/** 입력창에서 펼친 목록과 메뉴, 떠 있는 상세. 열려 있으면 Esc는 그것들의 몫이다. */
const OPEN_LISTS = ".fc-unified-deck, .fc-composer-menu, .context-rail-fly:not([inert]), .avatar-context-surface:not([inert]), .companion-partner-list[data-open], [data-modal-open=\"true\"], [data-holds-escape]";

/** 창마다 마지막으로 따른 말. 다른 함대로 가면 화면이 새로 서므로 창에 적어 둔다. */
const heardAsks = new WeakMap<ScreenWindowHost, number>();

const sameOwner = (a: PanelOwner, b: PanelOwner): boolean => a.commodoreId === b.commodoreId && a.taskforceId === b.taskforceId;
const ownerKey = ({ commodoreId, taskforceId }: PanelOwner): string => taskforceId !== null ? taskforceRowId(taskforceId) : commodoreId ?? "admiral";

/** 바탕화면의 캐릭터는 단체방을 사이드바 줄의 이름으로 부른다. */
function ownerOf({ commodoreId }: CompanionDeskAsk["person"]): PanelOwner {
  const room = commodoreId === undefined ? undefined : plainRowId(commodoreId);
  return commodoreId === undefined ? ADMIRAL : room === undefined || room === commodoreId
    ? { commodoreId, taskforceId: null } : { commodoreId: null, taskforceId: room };
}

const readWidth = (): number => globalThis.innerWidth;
const readHeight = (): number => globalThis.innerHeight;
function subscribeSize(notify: () => void): () => void {
  globalThis.addEventListener("resize", notify);
  return () => globalThis.removeEventListener("resize", notify);
}

const viewerOpen = (): boolean => getUnifiedViewerState() !== null;

/** 가운데에 선 화면. 콘솔과 같은 저장소가 정한다. `overlaid`면 설정이나 결과 보기가 보던 화면 위에 섰다. */
function useDeskView(): { readonly view: CompanionDeskView; readonly wide: boolean; readonly overlaid: boolean } {
  const { theWorld } = useFeatureRegistry();
  const readWorld = (): boolean => theWorld.getContext() === "world";
  const world = useSyncExternalStore(theWorld.subscribeContext, readWorld, readWorld);
  const board = useCommandBoardOpen();
  const stage = useActiveStageViewId() !== null;
  const settings = useSettingsModal().open;
  const viewer = useSyncExternalStore(subscribeUnifiedViewer, viewerOpen, viewerOpen);
  return {
    view: settings || stage || viewer ? "page" : world ? "world" : board ? "flow" : "talk",
    // 결과 보기는 대화만 한 폭에서도 읽힌다.
    wide: settings || stage || world || board,
    overlaid: settings || viewer,
  };
}

/** 콘솔이 고른 대화. 지휘관의 대화면 그 목표와, 그것을 맡은 사령관이다. */
function useSelection(): { readonly owner: PanelOwner; readonly objectiveId: string | null } {
  const surface = useConversationSurface();
  const objective = useOpenObjective();
  const { commodoreId, taskforceId, objectiveId } = surface?.params ?? {};
  const own = surface?.surfaceId === COMMODORE_SURFACE_ID && typeof commodoreId === "string" ? commodoreId : null;
  const room = surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof taskforceId === "string" ? taskforceId : null;
  const commodore = own ?? (surface ? null : objective?.commodoreId ?? null);
  const selected = typeof objectiveId === "string" ? objectiveId : surface ? null : objective?.objectiveId ?? null;
  return useMemo(() => ({ owner: { commodoreId: commodore, taskforceId: room }, objectiveId: selected }), [commodore, room, selected]);
}

/**
 * 콘솔의 왼쪽, 가운데, 오른쪽을 바탕화면의 세 칸으로 펼친다. 안은 콘솔의 것 그대로이고 고른 대화도 하나다.
 * 여기서는 칸의 자리와 크기, 나오고 물러나는 움직임, 접는 규칙만 맡는다. 콘솔 창과 페이지에서는 두 칸을 그대로 지나친다.
 */
export function ConsoleDesk({ left, center, notices }: {
  readonly left: ReactNode;
  readonly center: ReactNode;
  /** 화면 아래에 잠깐 뜨는 알림. */
  readonly notices: ReactNode;
}) {
  const chat = useContext(WindowChatContext);
  const windowHost = chat?.host ?? null;
  const host = windowHost?.desk ?? null;
  const target = chat?.desk ?? null;
  const active = host !== null && target !== null;
  const listening = host !== null && (active || chat?.quick != null);
  const veiled = chat?.veiled === true;
  // 갑판이 화면을 쓰는 동안에는 물러나 있는다. 접힌 것은 아니다.
  const shown = active && chat?.deck !== true ? target : CLOSED;
  const { left: leftOpen, center: centerOpen, right: rightOpen } = shown;
  const dismissed = target?.dismissed === true;
  const outside = target?.outside === true;
  const pins = target?.pins ?? PINS;
  const open = useMemo<DeskOpen>(() => ({ left: leftOpen, center: centerOpen, right: rightOpen }), [centerOpen, leftOpen, rightOpen]);
  const setOpen = useCallback((patch: Partial<DeskOpen>) => host?.open(patch), [host]);
  const popupRoot = chat?.popupRoot ?? null;

  const korean = useConsoleLocale() === "ko";
  const language = korean ? "ko" : "en";
  const lead = useFleetLead();
  const { theWorld } = useFeatureRegistry();
  const storage = useOptionalScreenStorage()?.device ?? null;
  const { view, wide, overlaid } = useDeskView();
  const selection = useSelection();
  const leftRef = useRef<HTMLDivElement | null>(null);
  const centerRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const noticesRef = useRef<HTMLDivElement | null>(null);
  const edgeRefs = useRef<Record<DeskSide, HTMLDivElement | null>>({ left: null, center: null, right: null });
  /** 커서가 가까이 온 손잡이. */
  const [near, setNear] = useState<DeskSide | null>(null);

  // ── 무엇이 서 있나 ──
  /** 가운데 칸이 다 물러날 때까지 보던 것을 그대로 둔다. */
  const [centerKept, setCenterKept] = useState(false);
  if (centerOpen && !centerKept) setCenterKept(true);
  const [rightKept, setRightKept] = useState(false);
  if (rightOpen && !rightKept) setRightKept(true);
  /** 오른쪽 칸이 고른 대화와 따로 보이는 사람. 캐릭터의 칩을 눌렀거나, 가운데를 접어 고른 대화가 없어졌다. */
  const [pinned, setPinned] = useState<PanelOwner | null>(null);
  const owner = pinned ?? selection.owner;
  const talking = view === "talk" && selection.objectiveId === null ? selection.owner : null;
  const zoom = windowHost?.getZoomFactor?.() ?? 1;
  const latest = useRef({ active, open, centerKept, owner, view, talking, zoom, resizing: false });
  latest.current = { ...latest.current, active, open, centerKept, owner, view, talking, zoom };
  const readPerson = useCallback((person: PanelOwner): CompanionDeskPerson => {
    const { commodoreId, taskforceId } = person;
    const connectionId = (taskforceId !== null ? taskforceServer(taskforceId) : commodoreId !== null ? serverOfCommodore(commodoreId) : null)?.id ?? lead?.id;
    const id = taskforceId !== null ? taskforceRowId(taskforceId) : commodoreId;
    return id === null || connectionId === undefined ? {} : { commodore: { connectionId, commodoreId: id } };
  }, [lead]);

  // ── 가운데를 부르는 일 ──
  /** 사람이 고른 것이 아니라 바탕화면의 말을 따라 고르는 중이다. */
  const quiet = useRef(false);
  const [answerOf, setAnswerOf] = useState<{ readonly owner: PanelOwner; readonly seq: number } | null>(null);
  const bringTalk = useCallback((run: () => void) => {
    quiet.current = true;
    try {
      showConsoleChat();
      closeCommandBoard();
      run();
    } finally { quiet.current = false; }
  }, []);
  const heard = useRef(0);
  useLayoutEffect(() => {
    const ask = target?.ask;
    if (!windowHost || !ask) return;
    heard.current = ask.seq;
    if (heardAsks.get(windowHost) === ask.seq) return;
    heardAsks.set(windowHost, ask.seq);
    const person = ownerOf(ask.person);
    if (ask.to === "work") {
      setPinned(person);
      return;
    }
    setPinned(null);
    if (ask.to === "flow") return;
    bringTalk(() => {
      if (person.taskforceId !== null) openTaskforce(person.taskforceId);
      else if (person.commodoreId === null) selectAdmiral();
      else openCommodoreConversation(person.commodoreId, ask.notice?.kind === "ask" ? { askId: ask.notice.id.slice(ask.notice.id.indexOf(":") + 1) } : {});
    });
    setAnswerOf(ask.latest && person.taskforceId === null ? { owner: person, seq: ask.seq } : null);
  }, [bringTalk, target?.ask, windowHost]);

  /** 설정이나 결과만 보려고 편 칸이다. 아래에 보던 화면이 없으므로 그것을 닫으면 칸도 함께 접힌다. */
  const [alone, setAlone] = useState(false);
  // 목록, 오른쪽 칸, 찾기, 퀵 입력 어디서든 콘솔의 화면을 고르면 가운데 칸이 올라온다.
  useEffect(() => {
    if (!listening) return undefined;
    const read = () => ({
      surface: getConversationSurface()?.nonce ?? 0,
      objective: getChromeState().keyboardFocusRequest?.requestId ?? 0,
      stage: getActiveStageViewId(),
      board: isCommandBoardOpen(),
      world: theWorld.getContext() === "world",
      settings: getSettingsModalSnapshot().open,
      viewer: viewerOpen(),
    });
    let before = read();
    const look = (): void => {
      const now = read();
      const was = before;
      before = now;
      if (quiet.current) return;
      const talks = now.surface > was.surface || now.objective > was.objective;
      if (!talks && !(now.stage !== null && now.stage !== was.stage) && !(now.board && !was.board) && !(now.world && !was.world) && !(now.settings && !was.settings) && !(now.viewer && !was.viewer)) return;
      // 오른쪽 칸은 새로 고른 사람을 따라간다.
      if (talks) setPinned(null);
      const stands = talks || now.stage !== was.stage || now.board && !was.board || now.world && !was.world;
      if (stands) setAlone(false);
      else if (!latest.current.open.center) setAlone(true);
      setOpen({ center: true });
    };
    const offs = [
      subscribeConversationSurface(look), subscribeChromeState(look), subscribeStageView(look),
      subscribeCommandBoard(look), theWorld.subscribeContext(look), subscribeSettingsModal(look), subscribeUnifiedViewer(look),
    ];
    return () => { for (const off of offs) off(); };
  }, [listening, setOpen, theWorld]);

  // 「결정」과 「채팅에서 보고 보기」는 가운데의 제독 대화에서 이어지고, 작전을 펼치는 일은 오른쪽 칸이 받는다.
  const admiral = useAdmiralSettled();
  const requests = `${admiral.requestedAsk?.nonce ?? 0}:${admiral.requestedReport?.nonce ?? 0}`;
  const railRequests = admiral.railOpenRequestNonce;
  const heardRequests = useRef({ requests, railRequests });
  useEffect(() => {
    const was = heardRequests.current;
    heardRequests.current = { requests, railRequests };
    if (!active) return;
    if (railRequests !== was.railRequests) {
      setPinned(ADMIRAL);
      setOpen({ right: true });
    }
    if (requests === was.requests || admiral.requestedAsk === null && admiral.requestedReport === null) return;
    bringTalk(selectAdmiral);
    setOpen({ center: true });
  }, [active, admiral.requestedAsk, admiral.requestedReport, bringTalk, railRequests, requests, setOpen]);

  // 지휘관의 대화를 열면 오른쪽 칸에도 그 목표를 펼친다.
  const { objectiveId } = selection;
  useEffect(() => {
    if (active && pinned === null && objectiveId !== null && selection.owner.commodoreId !== null) setExpandedObjective(selection.owner.commodoreId, objectiveId);
  }, [active, objectiveId, pinned, selection.owner.commodoreId]);
  const [detail, setDetail] = useState<{ readonly objectiveId: string; readonly nonce: number } | null>(null);
  const showDetail = useCallback((id: string) => {
    const commodoreId = findFleetObjective(id)?.item.commodoreId ?? null;
    if (sameOwner(owner, ADMIRAL)) setDetail((current) => ({ objectiveId: id, nonce: (current?.nonce ?? 0) + 1 }));
    else if (commodoreId !== null) {
      setExpandedObjective(commodoreId, id);
      if (commodoreId !== owner.commodoreId) setPinned({ commodoreId, taskforceId: null });
    }
    setOpen({ right: true });
  }, [owner, setOpen]);

  // ── 자리 ──
  const width = useSyncExternalStore(subscribeSize, readWidth);
  const height = useSyncExternalStore(subscribeSize, readHeight);
  const leftWidth = useSideBarState().width + DESK_EDGE;
  const [panelWidth, setPanelWidth] = useState(0);
  const rightWidth = (panelWidth || RIGHT_WIDTH) + DESK_EDGE;
  const [wanted, setWanted] = useState(() => readDeskWanted(storage?.get(DESKTOP_CENTER_SIZE_KEY)));
  const space = { width, height, left: leftOpen ? leftWidth : 0, right: rightOpen ? rightWidth : 0 };
  /** 고정한 가운데 칸이 지키는 자리. 끄는 동안에는 비운다. */
  const heldPlace = useRef<DeskCenter | null>(null);
  const place = (pins.center && centerOpen ? keepCenter(heldPlace.current, space, wide) : null) ?? placeCenter(space, wide, wanted);
  useLayoutEffect(() => { heldPlace.current = centerOpen ? place : null; });

  // 폭이 모자라면 나중에 편 것을 남기고 먼저 편 옆 칸을 접는다. 자리가 나면 돌려놓는다.
  const stash = useRef<{ readonly sides: readonly ("left" | "right")[]; readonly by: "left" | "center" | "right" } | null>(null);
  const last = useRef<"left" | "center" | "right">("center");
  const was = useRef({ open: CLOSED, view });
  const ownMove = useRef<Partial<DeskOpen> | null>(null);
  useLayoutEffect(() => {
    // 콘솔을 열었다 닫아도 접어 둔 칸을 기억한다.
    if (!active) return;
    const before = was.current;
    was.current = { open, view };
    if (dismissed) {
      stash.current = null;
      ownMove.current = null;
      return;
    }
    // 밖을 눌러 접었다. 밀려나 있던 칸은 고정한 것만 돌아온다.
    if (outside && stash.current) {
      const sides = stash.current.sides.filter((side) => pins[side]);
      stash.current = sides.length > 0 ? { ...stash.current, sides } : null;
    }
    const moved = ownMove.current;
    const byPerson = (side: "left" | "right"): boolean => open[side] !== before.open[side] && moved?.[side] !== open[side] && !(outside && !open[side]);
    if (moved && (moved.left === undefined || moved.left === open.left) && (moved.right === undefined || moved.right === open.right)) ownMove.current = null;
    const move = (patch: Partial<DeskOpen>): void => {
      ownMove.current = patch;
      setOpen(patch);
    };
    const bring = (sides: readonly ("left" | "right")[]): void => move(Object.fromEntries(sides.map((side) => [side, true])));
    const tuck = (side: "left" | "right"): void => {
      const held = stash.current;
      stash.current = { sides: [...held?.by === last.current ? held.sides : [], side], by: last.current };
      move({ [side]: false });
    };
    for (const side of ["left", "right"] as const) {
      if (!byPerson(side)) continue;
      const held = stash.current;
      stash.current = null;
      if (open[side]) last.current = side;
      else if (held && held.by === side) {
        bring(held.sides);
        return;
      }
    }
    if (open.center && (!before.open.center || before.view !== view)) last.current = "center";
    const fits = (keepsLeft: boolean, keepsRight: boolean): boolean => !open.center
      || centerFits({ width, height, left: keepsLeft ? leftWidth : 0, right: keepsRight ? rightWidth : 0 }, wide);
    if (open.right && !fits(open.left, true)) {
      if (last.current !== "right") tuck("right");
      else if (open.left) tuck("left");
    } else if (open.left && last.current === "center" && !fits(true, open.right)) {
      // 목록만으로도 모자란 좁은 화면이다. 목록을 덮은 채 두지 않고, 사람이 다시 펴면 그때는 위에 겹친다.
      tuck("left");
    } else if (open.left && !open.right && last.current === "right") {
      last.current = "left";
    } else if (stash.current && !(open.center && wide)) {
      const { sides, by } = stash.current;
      const back = [sides, ...sides.map((side) => [side])].find((some) => fits(open.left || some.includes("left"), open.right || some.includes("right")));
      if (!back) return;
      const rest = sides.filter((side) => !back.includes(side));
      stash.current = rest.length > 0 ? { sides: rest, by } : null;
      bring(back);
    }
  }, [active, dismissed, height, leftWidth, open, outside, pins, rightWidth, setOpen, view, wide, width]);

  // ── 움직임 ──
  const origin = useRef({ x: 0, y: 0 });
  // 돌아갈 자리는 접는 때의 것이다. 다 돌아간 뒤에는 알 수 없으므로 마지막 자리를 쥔다.
  if (target?.from) origin.current = { x: target.from.x / zoom, y: target.from.y / zoom };
  else if (centerOpen && !centerKept) origin.current = { x: place.x + place.width / 2, y: place.y + place.height / 2 };
  const geometry = useRef({ leftWidth, rightWidth, place });
  geometry.current = { leftWidth, rightWidth, place };
  const settleRef = useRef<() => void>(() => undefined);
  const [glides] = useState(() => {
    const onSettled = (): void => settleRef.current();
    // 손잡이는 칸과 함께 미끄러진다.
    const slide = (side: "left" | "right", element: () => HTMLElement | null, away: () => number): Glide => createGlide([element, () => edgeRefs.current[side]].map((part) => ({
      element: part,
      at: (value: number) => ({ transform: value === 1 ? "none" : `translate3d(${(1 - value) * away()}px, 0, 0)`, opacity: clampUnit(value * 3.3) }),
    })), { surface: element, onSettled });
    return {
      left: slide("left", () => leftRef.current, () => -(geometry.current.leftWidth + 40)),
      right: slide("right", () => rightRef.current, () => geometry.current.rightWidth + 40),
      center: createGlide([{
        element: () => centerRef.current,
        at: (value) => {
          const { x, y, width: w, height: h } = geometry.current.place;
          const small = ORIGIN_SIZE / Math.min(w, h);
          const dx = (origin.current.x - x - w / 2) * (1 - value);
          const dy = (origin.current.y - y - h / 2) * (1 - value);
          return {
            transform: value === 1 ? "none" : `translate3d(${dx}px, ${dy}px, 0) scale(${small + (1 - small) * value})`,
            opacity: Math.min(1, value * 7),
          };
        },
      }, {
        // 커지는 칸을 따라다니지 않고, 자리를 거의 잡았을 때 드러난다.
        element: () => edgeRefs.current.center,
        at: (value) => ({ opacity: clampUnit((value - 0.75) * 4) }),
      }], { omega: 17, surface: () => centerRef.current, onSettled }),
    };
  });
  const moving = useCallback((): boolean => glides.left.moving() || glides.center.moving() || glides.right.moving(), [glides]);

  /** 누를 수 있는 자리와 덮은 곳을 알린다. */
  const told = useRef("");
  const tell = useCallback(() => {
    const now = latest.current;
    if (!host || !now.active) return;
    const { leftWidth: fromLeft, rightWidth: fromRight, place: at } = geometry.current;
    const areaWidth = readWidth();
    const areaHeight = readHeight();
    const dip = (x0: number, y0: number, right: number, bottom: number): CompanionBounds[] => {
      const x = Math.max(0, Math.floor(x0 * now.zoom));
      const y = Math.max(0, Math.floor(y0 * now.zoom));
      const w = Math.ceil(Math.min(right, areaWidth) * now.zoom) - x;
      const h = Math.ceil(Math.min(bottom, areaHeight) * now.zoom) - y;
      return w > 0 && h > 0 ? [{ x, y, width: w, height: h }] : [];
    };
    const around = (element: Element): CompanionBounds[] => {
      if (element instanceof HTMLElement && element.style.visibility === "hidden") return [];
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 ? dip(box.left, box.top, box.right, box.bottom) : [];
    };
    const card = dip(at.x, at.y, at.x + at.width, at.y + at.height)[0] ?? null;
    const rects = now.resizing ? dip(0, 0, areaWidth, areaHeight) : [
      ...now.open.left ? dip(DESK_EDGE, DESK_EDGE, fromLeft, areaHeight - DESK_EDGE) : [],
      ...now.open.right ? dip(areaWidth - fromRight, DESK_EDGE, areaWidth - DESK_EDGE, areaHeight - DESK_EDGE) : [],
      ...now.open.center && card ? [card] : [],
      ...DESK_SIDES.flatMap((side) => [...edgeRefs.current[side]?.querySelectorAll("[data-desk-hit]") ?? []]).flatMap(around),
      ...popupSurfaces(popupRoot).flatMap(around),
      ...[...noticesRef.current?.querySelectorAll(".app-toast, .objective-records-mutation-error") ?? []].flatMap(around),
    ];
    const shape = {
      rects,
      left: now.open.left ? Math.round(fromLeft * now.zoom) : 0,
      right: now.open.right ? Math.round(fromRight * now.zoom) : 0,
      center: now.open.center ? card : null,
      view: now.open.center ? now.view : null,
      owner: readPerson(now.owner),
      talking: now.open.center && now.talking ? readPerson(now.talking) : null,
      heard: heard.current,
      ...(moving() ? {} : { settled: true as const }),
    };
    const text = JSON.stringify(shape);
    if (text === told.current) return;
    told.current = text;
    host.report(shape);
  }, [host, moving, popupRoot, readPerson]);

  /** 가운데에 세운 것을 모두 걷는다. 월드는 멈춰 두고, 쓰던 글은 저마다의 저장소에 남는다. */
  const clearCenter = useCallback(() => {
    quiet.current = true;
    try {
      // 고른 대화가 없어져도 오른쪽 칸은 보던 사람을 지킨다.
      setPinned(latest.current.owner);
      closeUnifiedViewer();
      showConsoleChat();
      closeCommandBoard();
      selectAdmiral();
    } finally { quiet.current = false; }
    setCenterKept(false);
  }, []);
  settleRef.current = () => {
    const now = latest.current;
    if (!now.active) return;
    if (!now.open.center && now.centerKept && glides.center.target() === 0 && !glides.center.moving()) clearCenter();
    if (!now.open.right && glides.right.target() === 0 && !glides.right.moving()) setRightKept(false);
    tell();
  };

  useLayoutEffect(() => {
    if (!active) return undefined;
    told.current = "";
    for (const glide of [glides.left, glides.center, glides.right]) glide.place(0);
    // 콘솔에서 보던 것이 가운데에 돌아오지 않으면 함께 걷는다.
    if (!latest.current.open.center) clearCenter();
    const elements = [leftRef.current, centerRef.current];
    return () => {
      for (const glide of [glides.left, glides.center, glides.right]) glide.place(0);
      for (const element of elements) for (const name of ["transform", "opacity", "visibility"]) element?.style.removeProperty(name);
      setCenterKept(false);
      setRightKept(false);
    };
  }, [active, clearCenter, glides]);

  /** 안쪽이 그려지고 창이 화면에 오른 뒤에 나온다. 접는 것은 기다리지 않는다. */
  const drive = useCallback((glide: Glide, goesOut: boolean, ready: boolean): (() => void) | undefined => {
    if (!goesOut) {
      if (glide.target() === 1 || glide.moving()) {
        glide.to(0);
        tell();
      } else {
        // 나오기를 기다리던 중에 접었다. 움직일 것이 없으니 바로 다 물러난 것으로 친다.
        glide.place(0);
        settleRef.current();
      }
      return undefined;
    }
    const start = (): void => {
      glide.to(1);
      tell();
    };
    if (!ready || glide.target() === 1) {
      tell();
      return undefined;
    }
    if (glide.moving()) {
      start();
      return undefined;
    }
    glide.prime(1);
    tell();
    // 가린 창이 드러나면 이 자리로 다시 온다.
    return veiled ? undefined : waitPresentedThen(document.body, start, SHOW_LIMIT_MS);
  }, [tell, veiled]);
  useLayoutEffect(() => active ? drive(glides.left, leftOpen, true) : undefined, [active, drive, glides, leftOpen]);
  useLayoutEffect(() => active ? drive(glides.center, centerOpen, true) : undefined, [active, centerOpen, drive, glides]);
  useLayoutEffect(() => active ? drive(glides.right, rightOpen, panelWidth > 0) : undefined, [active, drive, glides, panelWidth, rightOpen]);

  // 가운데 칸이 떠 있는 채 자리나 크기가 바뀌면 옮겨 간다. 안은 새 크기로 바로 놓고 겉모습만 이어 준다.
  const placed = useRef(place);
  useLayoutEffect(() => {
    const from = placed.current;
    placed.current = place;
    const element = centerRef.current;
    if (!active || !element) return;
    glides.left.refresh();
    glides.right.refresh();
    if (glides.center.moving()) glides.center.refresh();
    else if (centerOpen && glides.center.target() === 1 && !latest.current.resizing && typeof element.animate === "function"
      && (from.x !== place.x || from.y !== place.y || from.width !== place.width || from.height !== place.height)
      && !document.hidden && document.documentElement.dataset.reduceMotion !== "on" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      const dx = from.x + from.width / 2 - place.x - place.width / 2;
      const dy = from.y + from.height / 2 - place.y - place.height / 2;
      element.animate([
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${from.width / place.width}, ${from.height / place.height})` },
        { transform: "none" },
      ], { duration: SHIFT_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      edgeRefs.current.center?.animate([
        { transform: `translate3d(${from.x + from.width - place.x - place.width}px, ${from.y - place.y}px, 0)` },
        { transform: "none" },
      ], { duration: SHIFT_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    }
    tell();
  }, [active, centerOpen, glides, place.height, place.width, place.x, place.y, leftWidth, rightWidth, tell]); // eslint-disable-line react-hooks/exhaustive-deps -- `place`는 그릴 때마다 새 객체다.
  useLayoutEffect(() => { tell(); }, [near, owner, talking, tell, view, zoom]);

  // 오른쪽 칸의 폭은 콘솔에서처럼 사람이 끌어 정한다. 여기서는 재기만 한다.
  useLayoutEffect(() => {
    const panel = rightKept ? rightRef.current : null;
    if (!panel || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => {
      const layer = panel.querySelector<HTMLElement>('.panel-fade-layer[data-hidden="false"] [data-objective-panel-split]');
      if (layer && layer.offsetWidth > 0) setPanelWidth(layer.offsetWidth);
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
  }, [rightKept]);

  // 메뉴와 알림이 뜨고 지면 누를 수 있는 자리가 바뀐다.
  useEffect(() => {
    if (!active) return undefined;
    let frame = 0;
    const later = (): void => { frame ||= requestAnimationFrame(() => { frame = 0; tell(); }); };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    const watch = (): void => {
      sizes?.disconnect();
      for (const surface of popupSurfaces(popupRoot)) sizes?.observe(surface);
      later();
    };
    const changes = new MutationObserver(watch);
    const attributes = { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] };
    if (popupRoot) changes.observe(popupRoot, attributes);
    if (noticesRef.current) changes.observe(noticesRef.current, attributes);
    watch();
    globalThis.addEventListener("resize", later);
    return () => {
      changes.disconnect();
      sizes?.disconnect();
      globalThis.removeEventListener("resize", later);
      cancelAnimationFrame(frame);
    };
  }, [active, popupRoot, tell]);

  // ── 접는 규칙 ──
  const popupLayer = usePopupLayer();
  const wasOpen = useRef(open);
  useEffect(() => {
    const before = wasOpen.current;
    wasOpen.current = open;
    // 보던 결과를 콘솔로 가져간 것이면 거기서 이어 본다.
    if (!active && viewerOpen()) return;
    if (before.left && !open.left || before.center && !open.center || before.right && !open.right) popupLayer?.dismissAllLayers();
  }, [active, open, popupLayer]);
  const overlaidWas = useRef(overlaid);
  useEffect(() => {
    const before = overlaidWas.current;
    overlaidWas.current = overlaid;
    if (overlaid || !before || !alone) return;
    setAlone(false);
    if (active) setOpen({ center: false });
  }, [active, alone, overlaid, setOpen]);

  /** 누르기 시작할 때 떠 있던 메뉴가 있으면 그 한 번은 메뉴만 닫는다. */
  const popupsAtPress = useRef(false);
  useEffect(() => {
    if (!active) return undefined;
    const note = (): void => { popupsAtPress.current = (popupRoot?.childElementCount ?? 0) > 0; };
    window.addEventListener("pointerdown", note, true);
    return () => window.removeEventListener("pointerdown", note, true);
  }, [active, popupRoot]);

  // 가운데 칸이 물러나는 사이에 무엇을 누르면 보던 것을 먼저 걷는다. 남겨 두면 같은 화면을 다시 고른 것이 이미 열린 것으로 읽혀 칸이 올라오지 않는다.
  useEffect(() => {
    if (!active || centerOpen || !centerKept) return undefined;
    const finish = (): void => {
      glides.center.place(0);
      clearCenter();
    };
    window.addEventListener("click", finish, true);
    return () => window.removeEventListener("click", finish, true);
  }, [active, centerKept, centerOpen, clearCenter, glides]);

  useEffect(() => {
    if (!active) return undefined;
    // 월드처럼 글쇠를 다 가져가는 화면에서도 목록은 여닫힌다.
    const onShortcut = (event: KeyboardEvent): void => {
      if (event.code !== "KeyL" || !event.altKey || !(event.metaKey || event.ctrlKey) || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setOpen({ left: !latest.current.open.left });
    };
    // 안에서 열린 것이 먼저 물러난다. 아무도 듣지 않은 Esc만 가운데 칸을 접고, 그다음에 목록을 접는다.
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const { open: now, view: current } = latest.current;
      const focused = document.activeElement;
      if ((popupRoot?.childElementCount ?? 0) > 0 || rightRef.current?.contains(focused)) return;
      const inCenter = focused === null || focused === document.body || centerRef.current?.contains(focused) === true;
      if (now.center) {
        // 월드의 Esc는 월드 안의 것을 닫는다. 플로우는 안에서 열린 것부터 스스로 물러난다.
        if (current === "world" || current === "flow" && inCenter || centerRef.current?.querySelector(OPEN_LISTS)) return;
        event.preventDefault();
        setOpen({ center: false });
      } else if (now.left && (inCenter || leftRef.current?.contains(focused))) {
        event.preventDefault();
        setOpen({ left: false });
      }
    };
    window.addEventListener("keydown", onShortcut, true);
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("keydown", onShortcut, true);
      window.removeEventListener("keydown", onEscape);
    };
  }, [active, popupRoot, setOpen]);

  // 목록의 단추에 초점이 남으면 월드와 플로우가 글쇠를 받지 못한다. 월드는 콘솔에서처럼 아무것도 초점을 쥐지 않아야 걷는다.
  useEffect(() => {
    if (!active || !centerOpen || view === "talk") return;
    const element = centerRef.current;
    const focused = document.activeElement;
    if (!element || focused !== element && element.contains(focused)) return;
    if (view !== "world") element.focus({ preventScroll: true });
    else if (focused instanceof HTMLElement) focused.blur();
  }, [active, centerOpen, view]);

  // ── 크기 ──
  const drag = useRef<{ readonly id: number; readonly x: number; readonly y: number; readonly from: DeskCenter } | null>(null);
  const resize = (event: React.PointerEvent, x: number, y: number): void => {
    const held = drag.current;
    if (!held || held.id !== event.pointerId) return;
    // 어느 변을 끌어도 가로와 세로가 같은 비율로 바뀐다. 가운데를 지키는 칸은 반대쪽도 같은 만큼 움직이므로, 끄는 변이나 모서리가 커서를 따라오는 만큼을 잰다.
    const reachX = x * held.from.width / (held.from.centered ? 2 : 1);
    const reachY = y * held.from.height / 2;
    const factor = 1 + ((event.clientX - held.x) * reachX + (event.clientY - held.y) * reachY) / (reachX * reachX + reachY * reachY);
    const next = scaleCenter(held.from, factor, space, wide);
    if (next.width === wanted.width && next.squeezed?.width === wanted.squeezed?.width) return;
    heldPlace.current = null;
    setWanted(next);
  };
  const beginResize = (event: React.PointerEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: place };
    latest.current.resizing = true;
    tell();
  };
  const endResize = (): void => {
    if (!drag.current) return;
    drag.current = null;
    latest.current.resizing = false;
    tell();
    try {
      if (wanted.width !== undefined) storage?.set(DESKTOP_CENTER_SIZE_KEY, String(Math.round(wanted.width)));
    } catch {
      // 저장소가 가득 차도 지금 크기는 바뀐다.
    }
  };
  /** 오른쪽 칸의 선을 끄는 동안. 놓을 때까지 누를 수 있는 자리를 넓게 둔다. */
  const holdDivider = (event: React.PointerEvent): void => {
    if (event.button !== 0 || !(event.target instanceof Element) || !event.target.closest(".column-split-divider, .objective-records-side-bar-resize-handle")) return;
    latest.current.resizing = true;
    tell();
    const release = (): void => {
      for (const type of ["pointerup", "pointercancel", "blur"]) globalThis.removeEventListener(type, release);
      latest.current.resizing = false;
      tell();
    };
    for (const type of ["pointerup", "pointercancel", "blur"]) globalThis.addEventListener(type, release);
  };

  /** 바깥의 선을 잡으면 그 칸의 폭을 바꾸는 콘솔의 손잡이를 잡은 것으로 한다. */
  const pullDivider = (event: React.PointerEvent, within: HTMLElement | null): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const { pointerId, pointerType, isPrimary, clientX, clientY } = event;
    within?.querySelector('.objective-records-side-bar-resize-handle, .panel-fade-layer[data-hidden="false"] .column-split-divider')
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId, pointerType, isPrimary, clientX, clientY, button: 0, buttons: 1 }));
  };

  // ── 손잡이 ──
  const t = useT();
  const edgeAt: Readonly<Record<DeskSide, React.ComponentProps<typeof DeskEdge>["at"]>> = {
    left: { left: leftWidth },
    center: { left: place.x + place.width, top: place.y },
    right: { right: rightWidth },
  };
  const edgeGrip: Readonly<Record<DeskSide, React.ComponentProps<typeof DeskEdge>["grip"]>> = {
    left: { onPointerDown: (event) => pullDivider(event, leftRef.current) },
    center: { onPointerDown: beginResize, onPointerMove: (event) => resize(event, 1, -1), onLostPointerCapture: endResize },
    right: { onPointerDown: (event) => pullDivider(event, rightRef.current) },
  };

  // ── 오른쪽 칸의 길 ──
  const here = useMemo<InPlaceNavigation>(() => ({
    openObjective: (id, commodoreId) => openCommanderConversation(commodoreId ?? "", id),
    openObjectiveDetail: ({ objectiveId: id, ...request }) => host ? showDetail(id) : openObjectiveDetail({ objectiveId: id, ...request }),
    openCommodore: (id) => openCommodoreConversation(id),
    openTaskforce: (id, seq) => openTaskforce(id, seq === undefined ? {} : { requestSeq: seq, focusComposer: false }),
  }), [host, showDetail]);
  const navigation = useMemo<AdmiralNavigationOverrides>(() => ({
    openObjective: (id, commodoreId) => openCommanderConversation(commodoreId ?? "", id),
    openCommodore: (id, options) => options?.objectiveId ? openCommanderConversation(id, options.objectiveId) : openCommodoreConversation(id, options?.askId ? { askId: options.askId } : {}),
    openTaskforce: (id) => openTaskforce(id),
    openOperation: (taskId) => openAdmiralRailOverview(true, taskId),
    openPlanning: () => windowHost?.onTalk({ type: "planning", on: true }),
  }), [windowHost]);
  const ownerCommodoreId = owner.commodoreId;
  const panelHost = useMemo<CommodorePanelHost>(() => ({
    open: true,
    setOpen: (next) => setOpen({ right: next }),
    isDrawer: false,
    dockStageWidth: width,
    areaWidth: width,
    widthKey: DESKTOP_PANEL_WIDTH_KEY,
    escapesInside: true,
    closesOutside: true,
    openObjective: (id, commodoreId = ownerCommodoreId ?? "") => openCommanderConversation(commodoreId, id),
    openCommodore: (id) => openCommodoreConversation(id),
    detail,
  }), [detail, ownerCommodoreId, setOpen, width]);
  const readMachine = useCallback(() => owner.taskforceId !== null ? taskforceServer(owner.taskforceId)
    : owner.commodoreId !== null ? serverOfCommodore(owner.commodoreId) ?? lead : lead, [lead, owner]);
  const machine = useSyncExternalStore(subscribeCommodoreList, readMachine, readMachine);

  const centerShown = centerOpen || centerKept;
  const controls = useMemo<DeskControls | null>(() => active ? { ...open, centerShown, setOpen } : null, [active, centerShown, open, setOpen]);
  /** 가운데의 대화는 옆 패널을 제 안에 그리지 않고 오른쪽 칸에 맡긴다. */
  const seat = useMemo<CommodorePanelSeat | null>(() => active ? {
    open: rightOpen,
    setOpen: (right) => setOpen({ right }),
    toggle: () => setOpen({ right: !rightOpen }),
    isDrawer: false,
    openDetail: (request) => showDetail(request.objectiveId),
    inside: false,
  } : null, [active, rightOpen, setOpen, showDetail]);
  const bounds = { left: place.x, top: place.y, width: place.width, height: place.height };
  return (
    <DeskContext.Provider value={controls}>
      {centerOpen && !pins.center ? (
        <div
          className="desk-out"
          data-testid="desk-out"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => { if (!popupsAtPress.current) host?.open({ outside: true }); }}
        />
      ) : null}
      <div ref={leftRef} className="console-left" data-testid={active ? "desk-left" : undefined} inert={active && !leftOpen || undefined} style={active ? { width: leftWidth - DESK_EDGE } : undefined} onPointerDownCapture={active ? holdDivider : undefined}>
        {/* 월드는 가운데 칸에 선다. 목록 뒤에 비쳐 보일 것이 없다. */}
        <SideBarBackdropContext.Provider value={active ? "console" : null}>{left}</SideBarBackdropContext.Provider>
      </div>
      {/* 월드는 대화창 안과 제 밖에서 친 글쇠를 버린다. 월드가 선 동안 이 칸은 대화창이 아니고, 바닥을 눌러도 초점을 받지 않는다. */}
      <div
        ref={centerRef}
        className="console-center"
        inert={active && !centerOpen || undefined}
        style={active ? bounds : undefined}
        {...(active ? { ...view === "world" ? { role: "region" } : { role: "dialog", tabIndex: -1 }, "aria-label": korean ? "가운데 칸" : "Center", "data-view": view, "data-testid": "desk-center" } : {})}
      >
        <CommodorePanelSeatContext.Provider value={seat}>{center}</CommodorePanelSeatContext.Provider>
        {active ? <div ref={publishDeskPageRoot} className="desk-page-root" data-alone={alone || undefined} /> : null}
      </div>
      {centerOpen ? (
        <div className="desk-sides" aria-hidden="true" style={bounds}>
          {SIDES.map(([x, y, side]) => (
            <div
              key={side}
              data-side={side}
              data-testid={`desk-side-${side}`}
              onPointerDown={beginResize}
              onPointerMove={(event) => resize(event, x, y)}
              onLostPointerCapture={endResize}
            />
          ))}
        </div>
      ) : null}
      {rightKept && active ? (
        <ConversationPresenceSurface.Provider value={rightOpen ? "companion" : null}>
          <InPlaceNavigationContext.Provider value={here}>
            <AdmiralNavigationContext.Provider value={navigation}>
              <CommodorePanelHostContext.Provider value={panelHost}>
                <div
                  ref={rightRef}
                  className="console-right"
                  role="complementary"
                  aria-label={korean ? "오른쪽 칸" : "Right panel"}
                  data-testid="desk-right"
                  data-owner={ownerKey(owner)}
                  inert={!rightOpen || undefined}
                  style={{ width: panelWidth || undefined, visibility: "hidden" }}
                  onPointerDownCapture={holdDivider}
                >
                  <PanelFadeSwitch>
                    <MachineScope key={ownerKey(owner)} machine={machine}><OwnerPanel owner={owner} language={language} /></MachineScope>
                  </PanelFadeSwitch>
                </div>
              </CommodorePanelHostContext.Provider>
            </AdmiralNavigationContext.Provider>
          </InPlaceNavigationContext.Provider>
        </ConversationPresenceSurface.Provider>
      ) : null}
      {active ? DESK_SIDES.map((side) => (
        <DeskEdge
          key={side}
          side={side}
          open={open[side]}
          pinned={pins[side]}
          near={near === side}
          at={edgeAt[side]}
          labels={{
            group: t(`desk.${side}`),
            close: side === "left" ? t("desk.closeKeys", { keys: usesAppleCommandKey() ? "⌥⌘L" : "Ctrl+Alt+L" }) : t("desk.close"),
            pin: t(pins[side] ? "desk.unpin" : "desk.pin"),
          }}
          grip={edgeGrip[side]}
          edgeRef={(element) => { edgeRefs.current[side] = element; }}
          onNear={(next) => setNear((now) => next ? side : now === side ? null : now)}
          onSettled={tell}
          onClose={() => { setNear(null); setOpen({ [side]: false }); }}
          onPin={() => host?.open({ pins: { [side]: !pins[side] } })}
        />
      )) : null}
      <div ref={noticesRef} className="console-notices">{notices}</div>
      {active && answerOf ? <LatestAnswer key={answerOf.seq} commodoreId={answerOf.owner.commodoreId} onSeen={() => setAnswerOf(null)} /> : null}
    </DeskContext.Provider>
  );
}

/** 말풍선의 「모두 보기」로 열었다. 마지막 답이 오면 그 답이 시작하는 자리를 보인다. */
function LatestAnswer({ commodoreId, onSeen }: { readonly commodoreId: string | null; readonly onSeen: () => void }) {
  return commodoreId === null ? <AdmiralLatest onSeen={onSeen} /> : <CommodoreLatest commodoreId={commodoreId} onSeen={onSeen} />;
}

function AdmiralLatest({ onSeen }: { readonly onSeen: () => void }) {
  const { transcript } = useAdmiralSettled();
  useEffect(() => {
    const answer = transcript.findLast((entry) => entry.kind === "text" && !entry.planId);
    if (!answer) return;
    focusAdmiralReport(answer.seq);
    onSeen();
  }, [onSeen, transcript]);
  return null;
}

function CommodoreLatest({ commodoreId, onSeen }: { readonly commodoreId: string; readonly onSeen: () => void }) {
  const { entries } = useCommodore(commodoreId);
  useEffect(() => {
    const answer = entries.findLast((entry) => entry.kind === "text");
    if (!answer) return;
    revealCommodoreTurn(commodoreId, answer.at, `c${answer.seq}`, "message");
    onSeen();
  }, [commodoreId, entries, onSeen]);
  return null;
}
