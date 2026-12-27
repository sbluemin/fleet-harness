import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createAvatarHop, type AvatarHopHandle, type AvatarHopResult, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";
import { getConsoleAreaPopupRoot, useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { admiralTalkReturnsFocus, type AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import {
  COMPANION_CHAT_MIN_WIDTH,
  type CompanionBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { admiralChatShouldClose } from "./companion-chat-escape.js";
import { avatarSpotIn, CompanionChatHop, type ChatAvatarHopPhase, type ChatAvatarHopRequest } from "./companion-chat-hop.js";
import { AdmiralAvatar, type AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import {
  DRAWN_DELAY_FRAMES,
  waitAnimationFrames,
  waitPaintedThen,
} from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { focusAdmiralComposer, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { AdmiralDeck } from "../../../../features/admiral/client/deck/admiral-deck.js";
import type { CompanionAdmiralSource } from "../../../../features/companion/client/companion-admiral-source.js";
import type { Companion3dRuntimeHandle } from "../../../../features/companion/client/companion-3d-runtime.js";
import { CompanionOverlayStage, type CompanionMenuToggle } from "../../../../features/companion/client/companion-overlay-stage.js";
import { computeSafeRoamBounds, resolveDefaultPosition, type CompanionKeepOutRect } from "../../../../features/companion/client/companion-roam-simulation.js";
import type { CompanionOverlayHostCallbacks, CompanionWorkArea } from "../../../../features/companion/shared/companion-types.js";
import { useDeviceDisplaySettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { getWorldStoreSnapshot, subscribeWorldStore, type WorldAdmiralScreenSpot } from "../../../../features/the-world/client/world-store.js";
import { currentAvatarFuzz } from "../../../../features/workspace/client/components/mongle-3d-renderer.js";
import { useConsoleState } from "../hooks/use-store.js";
import { useConsoleLocale } from "../i18n/index.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import { useOptionalSlotValue, useScreenSlots, useScreenStorage } from "../runtime/screen-context.js";
import { CONSOLE_ADMIRAL_KEY } from "../runtime/screen-storage.js";
import type { ServerStore } from "../runtime/server-store.js";
import type { AdmiralTalkStore, CompanionChatSelection } from "./companion-chat-target.js";
import { closeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { openFleetFlow } from "../integration/fleet-flow.js";
import { canDrawAdmiral3d, StillAdmiral } from "./console-admiral-still.js";
import { ConsoleAdmiralPopover } from "./console-admiral-popover.js";
import { returnToWorldFromFlow } from "./flow-world-return.js";
import { readConsoleAdmiralMemory, rememberConsoleAdmiral } from "./console-admiral-memory.js";
import { createConsoleCompanionTransport } from "./console-admiral-transport.js";
import "./console-admiral.css";

/** 왼쪽 위에 뜨는 업데이트 말풍선. 사람이 제독을 그 자리에 놓았어도 비켜선다. */
const UPDATE_NOTICE_SELECTOR = ".command-band-update-bubble";
/** 더 월드 오른쪽에 열리는 구역 정보 패널. 제독·채팅·입안이 모두 옆으로 비켜선다. */
const DISTRICT_CARD_SELECTOR = ".the-world-district-card";
/** 제독보다 아래에 그려지는 펼친 메뉴. 팝업 뿌리에 뜨는 것은 이미 제독 위에 있어 넣지 않는다. */
const OPEN_MENU_SELECTOR = ".console-shell [role='menu'], .the-world-debug-popover, .the-world-quick-menu";
/** 사람이 놓은 자리여도 비켜서는 것. */
const FIRM_SELECTOR = `${UPDATE_NOTICE_SELECTOR}, ${OPEN_MENU_SELECTOR}, ${DISTRICT_CARD_SELECTOR}`;
/** 구역 정보 패널 옆으로 채팅·입안·말풍선이 비켜설 수 있는 최소 폭. */
const CHAT_SIDE_ROOM_MIN = COMPANION_CHAT_MIN_WIDTH + 24;
const DECK_SIDE_ROOM_MIN = 400;
const BUBBLE_SIDE_ROOM_MIN = 240;
/** 제독이 스스로는 가리지 않는 것. 사이드바, 입력창과 보내기 단추, 목표 흐름, 알림, 월드의 지도와 도구 줄이다. */
const CONTENT_SELECTOR = ".group-chat-column, .command-board-sheet-preview-stage, .objectives-shared-text-viewer, .objectives-result-markdown";
const KEEP_OUT_SELECTOR = [
  CONTENT_SELECTOR,
  ".objective-records-side-bar",
  ".group-chat-dock",
  ".commodore-decision-shell",
  ".commodore-decision-line",
  ".context-rail-stack",
  ".context-rail-fly",
  ".right-rail-tabs",
  ".right-rail-ico-badge",
  ".command-board-sheet-hold-banner",
  "[data-sheet-decision]",
  ".objectives-handed-actions",
  ".objectives-packet-action-sec",
  ".objectives-packet-ask-foot",
  ".objectives-packet-done-actions",
  ".objectives-packet-bar",
  ".objectives-packet-evidence-list",
  ".fc-composer-capsule",
  ".command-board-sheet-footer",
  FIRM_SELECTOR,
  ".approval-toasts > *",
  ".app-toast",
  ".the-world-minimap",
  ".the-world-approval-card",
  ".the-world-bar",
  ".the-world-overview-banner",
  ".the-world-chat-ambient-trigger",
].join(", ");

const DESKTOP_TOGGLES: readonly CompanionMenuToggle[] = ["stillOnBattery"];
const WEB_TOGGLES: readonly CompanionMenuToggle[] = [];
/** 월드 전환 비행용 아바타의 기준 키(발~정수리)와 캔버스 한 변(1.63 비율은 AdmiralDeck과 동일). */
const WORLD_HOP_BASE_SIZE_PX = 80;
const WORLD_HOP_CANVAS_SIZE_PX = Math.round(WORLD_HOP_BASE_SIZE_PX * 1.63);
const WORLD_HOP_FOOT_Y_PX = Math.round(WORLD_HOP_CANVAS_SIZE_PX * 0.74);

/** `console-admiral.css`의 `[data-fading]`과 같다. */
const HIDDEN_FADE_MS = 180;
/** `companion-chat.css`의 `[data-quick-closing]`과 같다. */
const QUICK_CLOSE_MS = 240;

const subscribeNothing = (): (() => void) => () => undefined;

const readSystemReducedMotion = (): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
  && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const subscribeSystemReducedMotion = (listener: () => void): (() => void) => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

const readWorldLifecycle = () => getWorldStoreSnapshot().lifecycle;

/** 떠나려는 제독이 선 자세로 돌아왔다는 소식을 기다리는 한도. */
const STAND_LIMIT_MS = 300;

type WorldAdmiralHandoffPhase = "console" | "to-world" | "world" | "to-console";

/** 사진이나 관전 화면에는 제독을 얹지 않는다. */
const isWorldFilming = (): boolean => {
  const { photoMode, cinemaMode } = getWorldStoreSnapshot();
  return photoMode || cinemaMode;
};

/** 월드의 하늘 시간대는 문서에만 적힌다. 월드가 화면에 없으면 비어 있다. */
const readWorldSky = (): string | undefined => document.documentElement.dataset.theWorldSkyPhase;
const subscribeWorldSky = (listener: () => void): (() => void) => {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-the-world-sky-phase"] });
  return () => observer.disconnect();
};

export interface ConsoleAdmiralUi extends CompanionChatSelection {
  readonly hidden: boolean;
}

export default function ConsoleAdmiralLayer({ server, store, ui, worldOnly = false }: {
  readonly server: ServerStore;
  readonly store: AdmiralTalkStore<{ readonly hidden: boolean }>;
  readonly ui: ConsoleAdmiralUi;
  /** 상시 데스크톱 컴패니언이 떠 있는 앱에서는 떠 있는 콘솔 제독·비행·팝오버를 끄고 더 월드 갑판 연동만 남긴다. */
  readonly worldOnly?: boolean;
}) {
  const hideFloating = worldOnly || ui.hidden;
  const shown = ui.form !== "away";
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const consoleTheme = useConsoleState().activeTheme;
  // 월드 위에서는 메뉴와 배지도 대화창처럼 콘솔 테마가 아니라 하늘 시간대를 따른다.
  const worldSky = useSyncExternalStore(subscribeWorldSky, readWorldSky);
  const theme = (worldSky ? worldSky === "day" : consoleTheme === "light") ? "light" : "dark";
  const storage = useScreenStorage();
  const companion = useScreenSlots().shell.companion ?? null;
  const shared = useOptionalSlotValue(companion?.behavior ?? null, null);
  const display = useDeviceDisplaySettingsStore().state;
  const systemReducedMotion = useSyncExternalStore(subscribeSystemReducedMotion, readSystemReducedMotion, () => false);
  const reducedMotion = display?.lightMotion === true || systemReducedMotion;
  const admiralSnap = useAdmiralSnapshot();
  const starState = admiralSnap.state?.star.state ?? "idle";
  const admiralFace = useMemo<AdmiralAvatarProps>(() => ({
    state: starState,
    activity: admiralSnap.state?.run.step ?? null,
    attentionTone: admiralSnap.state?.run.phase === "error" || admiralSnap.state?.star.reason === "admiral_turn_error" ? "coral" : "warn",
  }), [admiralSnap.state?.run.phase, admiralSnap.state?.run.step, admiralSnap.state?.star.reason, starState]);
  const theWorld = useProvidedFeatureRegistry()?.theWorld ?? null;
  const inWorld = useSyncExternalStore(
    theWorld?.subscribeContext ?? subscribeNothing,
    () => theWorld?.getContext() === "world",
  );
  const worldLifecycle = useSyncExternalStore(subscribeWorldStore, readWorldLifecycle);
  const wantsWorld = inWorld && worldLifecycle !== "escaping";
  const filming = useSyncExternalStore(subscribeWorldStore, isWorldFilming) && inWorld;

  const { width, height } = useConsoleAreaRect();
  const scaleFactor = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const workArea = useMemo<CompanionWorkArea>(() => ({ x: 0, y: 0, width, height, scaleFactor }), [height, scaleFactor, width]);

  // 대화창과 제독은 이 층이 떠 있는 동안에도 다시 세워진다. 처음 읽은 값을 붙들지 않고 저장소를 따라간다.
  const saved = useSyncExternalStore(
    useCallback((listener: () => void) => storage.device.subscribe(CONSOLE_ADMIRAL_KEY, listener), [storage]),
    () => storage.device.get(CONSOLE_ADMIRAL_KEY),
  );
  const memory = useMemo(() => readConsoleAdmiralMemory(saved), [saved]);
  const preferences = shared?.preferences ?? memory.preferences;

  const layerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLElement | null>(null);
  const hopElRef = useRef<HTMLDivElement | null>(null);
  const hopRef = useRef<AvatarHopHandle | null>(null);
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  const sourceRef = useRef<CompanionAdmiralSource | null>(null);
  const [handoffPhase, setHandoffPhase] = useState<WorldAdmiralHandoffPhase>(() => (wantsWorld ? "world" : "console"));
  const handoffPhaseRef = useRef<WorldAdmiralHandoffPhase>(handoffPhase);
  handoffPhaseRef.current = handoffPhase;
  /** 첫 입장 등에서 비행 `<AdmiralAvatar>`가 그려지고 화면에 오를 때까지 떠 있는 제독을 유지해 빈 프레임을 막는다. */
  const [worldHopHoldingFloating, setWorldHopHoldingFloating] = useState(false);
  const worldHopHoldingFloatingRef = useRef(worldHopHoldingFloating);
  worldHopHoldingFloatingRef.current = worldHopHoldingFloating;
  const worldHopWaitingPaintRef = useRef(false);
  const worldHopSeqRef = useRef(0);
  const cancelWorldHopPaintRef = useRef<(() => void) | null>(null);
  const cancelWorldHopSettleRef = useRef<(() => void) | null>(null);
  const worldLifecycleRef = useRef(worldLifecycle);
  worldLifecycleRef.current = worldLifecycle;
  /** 채팅 여닫기 아바타 이동. 월드 전환(`handoffPhase`)이 `"console"`일 때만 돌려 늘 한 명만 보이게 한다. */
  const chatHopSeqRef = useRef(0);
  const [chatHop, setChatHop] = useState<{
    readonly phase: ChatAvatarHopPhase;
    readonly seq: number;
    readonly anchor: CompanionPlacementAnchor | null;
    readonly from?: AvatarHopSpot | null;
  }>({ phase: "idle", seq: 0, anchor: null });
  const chatHopRef = useRef(chatHop);
  chatHopRef.current = chatHop;
  const [chatAvatarHeld, setChatAvatarHeld] = useState(false);
  const chatAvatarHeldRef = useRef(chatAvatarHeld);
  chatAvatarHeldRef.current = chatAvatarHeld;
  /** 떠 있는 제독이 마지막으로 선 자세를 알린 `selectionNonce`와, 그 소식을 기다리는 채팅 열기 비행. */
  const stoodNonceRef = useRef(-1);
  const standWaiterRef = useRef<(() => void) | null>(null);
  const [closingChat, setClosingChat] = useState(false);
  /** 숨긴 제독의 창은 날아갈 제독이 없어 제자리에서 흐려지기만 한다. */
  const [fadingChat, setFadingChat] = useState(false);
  /** 퀵 입력이 닫힐 때 말풍선과 카드가 함께 물러난다. */
  const [closingQuick, setClosingQuick] = useState(false);
  const [prevFormState, setPrevFormState] = useState(ui.form);
  if (prevFormState !== ui.form) {
    setPrevFormState(ui.form);
    if (
      width > 0 && height > 0 && !wantsWorld && !hideFloating && !filming && handoffPhase === "console"
      && prevFormState === "chat" && ui.form === "away" && chatAvatarHeld
    ) {
      setClosingChat(true);
    } else if (ui.form !== "away" && closingChat) {
      setClosingChat(false);
    }
    setFadingChat(!worldOnly && ui.hidden && !wantsWorld && prevFormState === "chat" && ui.form === "away");
    if (!worldOnly && !wantsWorld && !filming && prevFormState === "quick" && ui.form === "away" && ui.words === null && !reducedMotion) {
      setClosingQuick(true);
    } else if (ui.form !== "away" && closingQuick) {
      setClosingQuick(false);
    }
  }
  const lastChatTalkRef = useRef<ConsoleAdmiralUi>(ui);
  if (ui.form === "chat") lastChatTalkRef.current = ui;
  const lastQuickTalkRef = useRef<ConsoleAdmiralUi>(ui);
  if (ui.form === "quick") lastQuickTalkRef.current = ui;
  const prevChatFormRef = useRef(ui.form);
  const prevChatHandoffRef = useRef(handoffPhase);
  /** 더 월드 구역 정보 패널이 열려 있을 때 그 왼쪽 변(레이어 좌표). */
  const [districtLeft, setDistrictLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!inWorld) {
      setDistrictLeft(null);
      return undefined;
    }
    const layer = layerRef.current;
    const area = layer?.parentElement;
    if (!layer || !area) return undefined;
    let card: Element | null = null;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const current = area.querySelector(DISTRICT_CARD_SELECTOR);
      if (current !== card) {
        if (card) cardResize.unobserve(card);
        card = current;
        if (card) cardResize.observe(card);
      }
      if (!card || card.closest("[inert]")) {
        setDistrictLeft(null);
        return;
      }
      const box = card.getBoundingClientRect();
      if (!box.width || !box.height) {
        setDistrictLeft(null);
        return;
      }
      const origin = layer.getBoundingClientRect();
      const left = Math.round(box.left - origin.left);
      setDistrictLeft(left > 0 && left < origin.width ? left : null);
    };
    const schedule = (): void => {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    };
    const cardResize = new ResizeObserver(schedule);
    const observer = new MutationObserver(schedule);
    observer.observe(area, { childList: true, subtree: true });
    measure();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
      cardResize.disconnect();
    };
  }, [height, inWorld, width]);
  // 구역 정보 패널이 열리거나 닫히면 클릭을 기다리지 않고 바로 비키거나 돌아온다.
  useEffect(() => { runtimeRef.current?.leaveKeepOut(); }, [districtLeft]);
  const popoverArea = useMemo<CompanionWorkArea>(
    () => districtLeft !== null && districtLeft >= CHAT_SIDE_ROOM_MIN ? { ...workArea, width: districtLeft } : workArea,
    [districtLeft, workArea],
  );
  const deckArea = useMemo<CompanionWorkArea>(
    () => districtLeft !== null && districtLeft >= DECK_SIDE_ROOM_MIN ? { ...workArea, width: districtLeft } : workArea,
    [districtLeft, workArea],
  );
  const bubbleArea = useMemo<CompanionWorkArea>(
    () => districtLeft !== null && districtLeft >= BUBBLE_SIDE_ROOM_MIN ? { ...workArea, width: districtLeft } : workArea,
    [districtLeft, workArea],
  );
  const [anchor, setAnchor] = useState<CompanionPlacementAnchor | null>(null);
  /** 갑판에는 제독도 함께 선다. 갑판이 걷힐 때까지 화면 위의 제독은 내린다. 바탕화면과 같다. */
  const planning = ui.form === "deck";
  const [decked, setDecked] = useState(false);
  /** 갑판을 끌어 옮긴 자리. */
  const [placed, setPlaced] = useState<CompanionPlacementAnchor | null>(null);
  if (planning && !decked) setDecked(true);
  /** 갑판은 퀵 입력 카드에서 넓어진다. */
  const deckFrom = useRef<CompanionBounds | null>(null);
  const noteQuickBounds = useCallback((bounds: CompanionBounds | null) => {
    if (bounds) deckFrom.current = bounds;
    setQuickBounds(bounds);
  }, []);
  /** 퀵 입력이 선 자리. 완료 두 줄이 비켜 선다. */
  const [quickBounds, setQuickBounds] = useState<CompanionBounds | null>(null);
  /** 퀵 입력 카드와 위 말풍선까지 합친 자리. 완료 두 줄이 말풍선 위를 덮지 않게 한다. */
  const [quickOccupied, setQuickOccupied] = useState<CompanionBounds | null>(null);
  /** 대화창을 열기 전에 쓰던 자리. 닫으면 초점을 돌려준다. */
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const transport = useMemo(() => createConsoleCompanionTransport(server), [server]);
  const connections = useMemo(() => [{
    id: server.id,
    kind: server.connection.kind,
    label: "",
  }], [server]);
  // 끊겼다 이어지면 그사이의 제독 상태와 소식을 바로 다시 읽는다.
  useEffect(() => subscribeServerConsoleReconnect(server, () => void sourceRef.current?.refreshNow()), [server]);

  const hasArea = width > 0 && height > 0;
  const deckedRef = useRef(decked);
  deckedRef.current = decked;
  const uiHiddenRef = useRef(hideFloating);
  uiHiddenRef.current = hideFloating;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const widthRef = useRef(width);
  widthRef.current = width;
  const heightRef = useRef(height);
  heightRef.current = height;
  const actorSizePrefRef = useRef(preferences.actorSize);
  actorSizePrefRef.current = preferences.actorSize;
  const memoryPosRef = useRef(memory.position);
  memoryPosRef.current = memory.position;

  useLayoutEffect(() => {
    const hopEl = hopElRef.current;
    if (!hasArea || !hopEl) return undefined;
    const handle = createAvatarHop(hopEl, {
      base: () => ({ x: 0, y: 0, size: WORLD_HOP_BASE_SIZE_PX }),
      origin: "50% 100%",
    });
    hopRef.current = handle;
    return () => {
      handle.dispose();
      if (hopRef.current === handle) hopRef.current = null;
    };
  }, [hasArea]);

  const toLayerSpot = useCallback((spot: WorldAdmiralScreenSpot): AvatarHopSpot | null => {
    const origin = layerRef.current?.getBoundingClientRect();
    if (!origin) return null;
    return { x: spot.x - origin.left, y: spot.y - origin.top, size: spot.size };
  }, []);

  const readConsoleFootSpot = useCallback((): AvatarHopSpot => {
    const drawn = runtimeRef.current?.getPerfStats().admiral;
    if (drawn) return { x: drawn.x, y: drawn.y, size: drawn.actorSizePx };
    const button = layerRef.current?.querySelector<HTMLElement>(".console-admiral-still");
    if (button) {
      return {
        x: button.offsetLeft + button.offsetWidth / 2,
        y: button.offsetTop + button.offsetHeight,
        size: Math.round(button.offsetHeight / 1.63),
      };
    }
    const w = widthRef.current;
    const h = heightRef.current;
    const bounds = computeSafeRoamBounds(w, h, actorSizePrefRef.current);
    const savedPos = memoryPosRef.current;
    const pos = savedPos
      ? { x: savedPos.xRatio * w, y: savedPos.yRatio * h }
      : resolveDefaultPosition(bounds);
    return { x: pos.x, y: pos.y, size: bounds.actorSizePx };
  }, []);

  // 월드 입장·퇴장(escaping 페이드 포함) 비행 중이거나 월드에서 갑판이 열린 동안 3D 월드 제독을 숨겨 늘 한 명만 보이게 한다.
  const hideWorldAdmiral = inWorld && (decked || (!hideFloating && handoffPhase !== "world"));
  const closeHideFrameRef = useRef(0);
  const cancelChatHop = useCallback((): void => {
    if (closeHideFrameRef.current) {
      window.cancelAnimationFrame(closeHideFrameRef.current);
      closeHideFrameRef.current = 0;
    }
    chatHopSeqRef.current += 1;
    const next = { phase: "idle" as const, seq: chatHopSeqRef.current, anchor: null };
    chatHopRef.current = next;
    setChatHop(next);
    chatAvatarHeldRef.current = false;
    setChatAvatarHeld(false);
    setClosingChat(false);
  }, []);
  useLayoutEffect(() => {
    if (!theWorld) return undefined;
    theWorld.setAdmiralHandoffHidden(hideWorldAdmiral);
    return () => {
      if (hideWorldAdmiral) theWorld.setAdmiralHandoffHidden(false);
    };
  }, [hideWorldAdmiral, theWorld]);

  const clearWorldHopWaiters = useCallback((clearWaitingAttr = true): void => {
    cancelWorldHopPaintRef.current?.();
    cancelWorldHopPaintRef.current = null;
    cancelWorldHopSettleRef.current?.();
    cancelWorldHopSettleRef.current = null;
    worldHopWaitingPaintRef.current = false;
    if (clearWaitingAttr && hopElRef.current) {
      delete hopElRef.current.dataset.waitingPaint;
    }
  }, []);

  useEffect(() => () => clearWorldHopWaiters(), [clearWorldHopWaiters]);

  const placeWorldHopAtSpot = useCallback((hopEl: HTMLElement, spot: AvatarHopSpot): void => {
    const scale = WORLD_HOP_BASE_SIZE_PX > 0 ? spot.size / WORLD_HOP_BASE_SIZE_PX : 1;
    hopEl.style.transformOrigin = "50% 100%";
    hopEl.style.transform = Math.abs(scale - 1) < 0.001
      ? `translate(${spot.x}px, ${spot.y}px)`
      : `translate(${spot.x}px, ${spot.y}px) scale(${scale})`;
  }, []);

  const inWorldRef = useRef(inWorld);
  inWorldRef.current = inWorld;
  const prevWantsWorldRef = useRef(wantsWorld);
  useLayoutEffect(() => {
    if (!hasArea) return;
    if (prevWantsWorldRef.current === wantsWorld) return;
    prevWantsWorldRef.current = wantsWorld;
    const seq = worldHopSeqRef.current + 1;
    worldHopSeqRef.current = seq;
    const hop = hopRef.current;
    const hopEl = hopElRef.current;

    if (wantsWorld) {
      cancelChatHop();
      clearWorldHopWaiters();
      // 월드 입장 시 떠 있던 콘솔 팝오버·퀵 입력은 접고 갑판만 유지한다.
      const form = store.get().form;
      if (form !== "away" && form !== "deck") {
        store.send({ type: "close" });
      }
      if (uiHiddenRef.current || deckedRef.current || !hop || !hopEl || !theWorld) {
        hop?.cancel();
        if (hopEl) hopEl.style.visibility = "hidden";
        theWorld?.setAdmiralHandoffHidden(deckedRef.current);
        worldHopHoldingFloatingRef.current = false;
        setWorldHopHoldingFloating(false);
        handoffPhaseRef.current = "world";
        setHandoffPhase("world");
        return;
      }
      const settleToWorld = (): void => {
        clearWorldHopWaiters();
        hop.cancel();
        hopEl.style.visibility = "hidden";
        theWorld.setAdmiralHandoffHidden(deckedRef.current);
        worldHopHoldingFloatingRef.current = false;
        setWorldHopHoldingFloating(false);
        handoffPhaseRef.current = "world";
        setHandoffPhase("world");
      };
      const readWorldTarget = (): AvatarHopSpot | null => {
        const reading = theWorld.readAdmiralScreenSpot();
        if (reading.spot) return toLayerSpot(reading.spot);
        if (reading.sceneHidden) {
          settleToWorld();
        }
        return null;
      };
      const onEnterDone = (result: AvatarHopResult): void => {
        if (result.outcome !== "arrived") return;
        clearWorldHopWaiters();
        hopEl.style.visibility = "hidden";
        theWorld.setAdmiralHandoffHidden(deckedRef.current);
        worldHopHoldingFloatingRef.current = false;
        setWorldHopHoldingFloating(false);
        handoffPhaseRef.current = "world";
        setHandoffPhase("world");
      };
      const interruptingExit = handoffPhaseRef.current === "to-console" && hop.isActive();
      if (interruptingExit) {
        theWorld.setAdmiralHandoffHidden(true);
        hopEl.style.visibility = "visible";
        worldHopHoldingFloatingRef.current = false;
        setWorldHopHoldingFloating(false);
        handoffPhaseRef.current = "to-world";
        setHandoffPhase("to-world");
        hop.start({
          to: readWorldTarget,
          kind: "hop",
          reducedMotion: reducedMotionRef.current,
          onDone: onEnterDone,
        });
        return;
      }
      if (reducedMotionRef.current) {
        // 움직임 줄이기는 이동 연출 없이 목표가 준비되는 순간 바로 전환한다. 로딩 중에는 떠 있는 제독을 유지한다.
        theWorld.setAdmiralHandoffHidden(true);
        hopEl.dataset.waitingPaint = "true";
        hopEl.style.visibility = "visible";
        worldHopHoldingFloatingRef.current = true;
        setWorldHopHoldingFloating(true);
        handoffPhaseRef.current = "to-world";
        setHandoffPhase("to-world");
        hop.start({
          from: readConsoleFootSpot(),
          to: readWorldTarget,
          kind: "hop",
          reducedMotion: true,
          onDone: onEnterDone,
        });
        return;
      }

      theWorld.setAdmiralHandoffHidden(true);
      // IntersectionObserver가 첫 그리기를 시작하도록 뷰포트 안 현재 제독 자리에 투명하게 먼저 배치한다.
      placeWorldHopAtSpot(hopEl, readConsoleFootSpot());
      hopEl.dataset.waitingPaint = "true";
      hopEl.style.visibility = "visible";
      worldHopWaitingPaintRef.current = true;
      worldHopHoldingFloatingRef.current = true;
      setWorldHopHoldingFloating(true);
      handoffPhaseRef.current = "to-world";
      setHandoffPhase("to-world");

      cancelWorldHopPaintRef.current = waitPaintedThen(
        () => hopElRef.current,
        () => {
          cancelWorldHopPaintRef.current = null;
          if (worldHopSeqRef.current !== seq || handoffPhaseRef.current !== "to-world") return;
          if (uiHiddenRef.current || deckedRef.current || worldLifecycleRef.current === "open") {
            settleToWorld();
            return;
          }
          if (theWorld.readAdmiralScreenSpot().sceneHidden) {
            settleToWorld();
            return;
          }
          worldHopWaitingPaintRef.current = false;
          // 기다리는 동안 떠 있는 제독이 걸었을 수 있으므로 바꾸는 순간의 자리를 다시 읽는다.
          placeWorldHopAtSpot(hopEl, readConsoleFootSpot());
          delete hopEl.dataset.waitingPaint;
          // 비행 아바타를 보이게 한 뒤 두 프레임 지나 합성된 다음에 원래 제독을 숨기고 비행을 시작한다.
          cancelWorldHopSettleRef.current = waitAnimationFrames(DRAWN_DELAY_FRAMES, () => {
            cancelWorldHopSettleRef.current = null;
            if (worldHopSeqRef.current !== seq || handoffPhaseRef.current !== "to-world") return;
            if (uiHiddenRef.current || deckedRef.current || worldLifecycleRef.current === "open") {
              settleToWorld();
              return;
            }
            const launchFrom = readConsoleFootSpot();
            worldHopHoldingFloatingRef.current = false;
            setWorldHopHoldingFloating(false);
            hop.start({
              from: launchFrom,
              to: readWorldTarget,
              kind: "hop",
              reducedMotion: reducedMotionRef.current,
              onDone: onEnterDone,
            });
          });
        },
        { timeoutMs: null, settleFrames: 1 },
      );
      return;
    }

    // 월드 퇴장 → 콘솔 복귀 (escaping 페이드가 남아 있으면 3D 월드 제독을 계속 숨긴다)
    const wasHoldingFloating = worldHopHoldingFloatingRef.current;
    const wasWaitingPaint = worldHopWaitingPaintRef.current;
    clearWorldHopWaiters();
    worldHopHoldingFloatingRef.current = false;
    setWorldHopHoldingFloating(false);
    const keepWorldHidden = inWorldRef.current && (deckedRef.current || !uiHiddenRef.current);
    if (uiHiddenRef.current || deckedRef.current || !hop || !hopEl || !theWorld) {
      hop?.cancel();
      if (hopEl) hopEl.style.visibility = "hidden";
      theWorld?.setAdmiralHandoffHidden(keepWorldHidden);
      if (deckedRef.current) setAnchor(findAnchor());
      handoffPhaseRef.current = "console";
      setHandoffPhase("console");
      return;
    }
    if (wasWaitingPaint || (wasHoldingFloating && !hop.isActive())) {
      // 비행 아바타가 아직 출발하지 않았고 콘솔 제독이 자리에 그대로 있으므로 즉시 콘솔 상태로 돌아간다.
      hop.cancel();
      hopEl.style.visibility = "hidden";
      theWorld.setAdmiralHandoffHidden(keepWorldHidden);
      handoffPhaseRef.current = "console";
      setHandoffPhase("console");
      return;
    }
    const onExitDone = (result: AvatarHopResult): void => {
      if (result.outcome !== "arrived") return;
      handoffPhaseRef.current = "console";
      setHandoffPhase("console");
    };
    if (handoffPhaseRef.current === "to-world" && hop.isActive()) {
      theWorld.setAdmiralHandoffHidden(keepWorldHidden);
      handoffPhaseRef.current = "to-console";
      setHandoffPhase("to-console");
      hop.reverse({
        to: readConsoleFootSpot,
        kind: "fold",
        reducedMotion: reducedMotionRef.current,
        onDone: onExitDone,
      });
      return;
    }
    const lastWorld = theWorld.getLastAdmiralScreenSpot();
    const fromSpot = lastWorld ? toLayerSpot(lastWorld) : null;
    theWorld.setAdmiralHandoffHidden(keepWorldHidden);
    if (!fromSpot) {
      hop.cancel();
      hopEl.style.visibility = "hidden";
      handoffPhaseRef.current = "console";
      setHandoffPhase("console");
      return;
    }
    hopEl.style.visibility = "visible";
    handoffPhaseRef.current = "to-console";
    setHandoffPhase("to-console");
    hop.start({
      from: fromSpot,
      to: readConsoleFootSpot,
      kind: "hop",
      reducedMotion: reducedMotionRef.current,
      onDone: onExitDone,
    });
  }, [cancelChatHop, clearWorldHopWaiters, hasArea, placeWorldHopAtSpot, readConsoleFootSpot, store, theWorld, toLayerSpot, wantsWorld]);

  // 첫 그리기를 기다리는 동안 월드가 열리거나 갑판·숨김·촬영 상태가 되면 떠 있는 제독을 남기지 않고 바로 월드 상태로 마친다.
  useLayoutEffect(() => {
    if (handoffPhase !== "to-world" || !worldHopHoldingFloating) return;
    if (!decked && !hideFloating && !filming && worldLifecycle !== "open") return;
    clearWorldHopWaiters();
    hopRef.current?.cancel();
    if (hopElRef.current) hopElRef.current.style.visibility = "hidden";
    theWorld?.setAdmiralHandoffHidden(deckedRef.current);
    worldHopHoldingFloatingRef.current = false;
    setWorldHopHoldingFloating(false);
    handoffPhaseRef.current = "world";
    setHandoffPhase("world");
  }, [clearWorldHopWaiters, decked, filming, handoffPhase, hideFloating, theWorld, worldHopHoldingFloating, worldLifecycle]);

  const hopVisible = handoffPhase === "to-world" || handoffPhase === "to-console";
  useLayoutEffect(() => {
    const hopEl = hopElRef.current;
    if (!hopEl) return;
    hopEl.style.visibility = hopVisible ? "visible" : "hidden";
  }, [hopVisible]);

  const findAnchor = useCallback((): CompanionPlacementAnchor => {
    if (inWorld) {
      const worldSpot = theWorld?.readAdmiralScreenSpot().spot ?? theWorld?.getLastAdmiralScreenSpot() ?? null;
      const origin = layerRef.current?.getBoundingClientRect();
      if (worldSpot && origin) {
        const actorSize = Math.min(64, Math.max(36, Math.round(worldSpot.size)));
        return {
          x: Math.round(worldSpot.x - origin.left),
          y: Math.round(worldSpot.y - origin.top - actorSize * 0.42),
          actorSize,
        };
      }
    }
    const drawn = runtimeRef.current?.getPerfStats().admiral;
    if (drawn) return { x: drawn.hitX, y: drawn.restY, actorSize: drawn.actorSizePx };
    const button = layerRef.current?.querySelector<HTMLElement>(".console-admiral-still");
    if (button) return { x: button.offsetLeft + button.offsetWidth / 2, y: button.offsetTop + button.offsetHeight / 2, actorSize: button.offsetHeight };
    const bounds = computeSafeRoamBounds(width, height, preferences.actorSize);
    return { ...resolveDefaultPosition(bounds), actorSize: bounds.actorSizePx };
  }, [height, inWorld, preferences.actorSize, theWorld, width]);

  // 채팅 여닫기 이동은 월드 밖(`!wantsWorld`)이고 월드 퇴장 비행이 끝난 뒤(`handoffPhase === "console"`)에만 돈다.
  const waitingForWorldExit = !wantsWorld && !hideFloating && !filming && handoffPhase === "to-console" && ui.form === "chat";
  useLayoutEffect(() => {
    const prevForm = prevChatFormRef.current;
    const prevHandoff = prevChatHandoffRef.current;
    prevChatFormRef.current = ui.form;
    prevChatHandoffRef.current = handoffPhase;
    if (!hasArea || wantsWorld || hideFloating || filming) {
      if (chatHopRef.current.phase !== "idle" || chatAvatarHeldRef.current || closingChat) cancelChatHop();
      return;
    }
    if (handoffPhase !== "console") {
      // 월드 퇴장 비행 중 채팅이 열렸으면 그 비행이 끝날 때까지 헤더 아바타만 숨기고 한 명을 유지한다.
      if (handoffPhase === "to-console" && ui.form === "chat" && popoverRef.current) {
        popoverRef.current.dataset.hopOpening = "true";
      } else if (chatHopRef.current.phase !== "idle" || chatAvatarHeldRef.current || closingChat) {
        cancelChatHop();
      }
      return;
    }
    // 월드 입장이 출발 전에 취소되면 비행 없이 바로 콘솔로 돌아온다. 그때도 채팅으로 옮겨 가야 둘이 되지 않는다.
    const worldJustLanded = prevHandoff !== "console" && ui.form === "chat";
    // 갑판에서 넘어오면 갑판에 선 제독이 그 자리에서 뜬다.
    const deckStar = prevForm === "deck" ? layerRef.current?.querySelector(".admiral-deck-star .admiral-avatar") : null;
    if (ui.form === "chat" && (prevForm !== "chat" || worldJustLanded)) {
      const seq = chatHopSeqRef.current + 1;
      chatHopSeqRef.current = seq;
      const resumingClose = chatHopRef.current.phase === "close";
      const targetAnchor = resumingClose ? (chatHopRef.current.anchor ?? anchor ?? findAnchor()) : (anchor ?? findAnchor());
      if (resumingClose) {
        chatAvatarHeldRef.current = true;
        setChatAvatarHeld(true);
      }
      setClosingChat(false);
      const next = { phase: "open" as const, seq, anchor: targetAnchor, from: deckStar && layerRef.current ? avatarSpotIn(deckStar, layerRef.current) : null };
      chatHopRef.current = next;
      setChatHop(next);
      return;
    }
    if (prevForm === "chat" && ui.form === "away") {
      if (!chatAvatarHeldRef.current) {
        cancelChatHop();
        return;
      }
      const seq = chatHopSeqRef.current + 1;
      chatHopSeqRef.current = seq;
      setClosingChat(true);
      const next = { phase: "close" as const, seq, anchor: anchor ?? findAnchor() };
      chatHopRef.current = next;
      setChatHop(next);
      return;
    }
    if (ui.form !== "chat" && ui.form !== "away" && (chatHopRef.current.phase !== "idle" || chatAvatarHeldRef.current || closingChat)) {
      cancelChatHop();
    }
  }, [anchor, cancelChatHop, closingChat, filming, findAnchor, handoffPhase, hasArea, ui.form, ui.hidden, wantsWorld]);

  useLayoutEffect(() => {
    if (!waitingForWorldExit) return undefined;
    const popover = popoverRef.current;
    if (!popover) return undefined;
    popover.dataset.hopOpening = "true";
    return () => {
      if (chatHopRef.current.phase === "idle" && popoverRef.current === popover) {
        delete popover.dataset.hopOpening;
      }
    };
  }, [waitingForWorldExit]);

  // 창이 모두 물러난 뒤에 플로우를 접는다. 먼저 접으면 흐려지는 동안 대화가 비친다.
  // 월드에서 연 플로우였으면 그다음에 월드로 돌아간다. 제독이 제자리에 선 뒤라 거기서 이어 뛴다.
  // 상시 컴패니언 앱에서는 플로우 창 닫힘을 `ConsoleAdmiralHost`가 컴패니언 브리지로 받아 처리한다.
  const chatGone = !worldOnly && ui.form !== "chat" && !closingChat && !fadingChat;
  useEffect(() => {
    if (!chatGone) return;
    closeCommandBoard(server);
    returnToWorldFromFlow();
  }, [chatGone, server]);

  useEffect(() => {
    if (!fadingChat) return undefined;
    const timer = setTimeout(() => setFadingChat(false), reducedMotion ? 0 : HIDDEN_FADE_MS);
    return () => clearTimeout(timer);
  }, [fadingChat, reducedMotion]);

  useEffect(() => {
    if (!closingQuick) return undefined;
    if (wantsWorld || filming) {
      setClosingQuick(false);
      return undefined;
    }
    const timer = setTimeout(() => setClosingQuick(false), reducedMotion ? 0 : QUICK_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [closingQuick, filming, reducedMotion, wantsWorld]);

  const chatHopRequest = useMemo<ChatAvatarHopRequest>(() => ({
    phase: chatHop.phase,
    seq: chatHop.seq,
    anchor: chatHop.anchor,
    from: chatHop.from,
    reducedMotion,
  }), [chatHop.anchor, chatHop.from, chatHop.phase, chatHop.seq, reducedMotion]);

  // 갑판의 제독은 비행 아바타가 이어받을 때까지 서 있다. 그 전에 갑판이 다 접혔으면 이어받은 뒤에 걷는다.
  const deckHandover = !planning && ui.form === "chat" ? chatAvatarHeld ? "taken" as const : chatHop.phase === "open" ? "waits" as const : undefined : undefined;
  const [deckFolded, setDeckFolded] = useState(false);
  if (deckFolded && deckHandover !== "waits") {
    setDeckFolded(false);
    setDecked(false);
  }

  /** 떠 있는 제독이 하던 몸짓을 접고 설 때까지 비행 아바타를 붙든다. 보이는 제독이 없으면 기다릴 것도 없다. */
  const handleChatHopLeaving = useCallback((): Promise<void> | undefined => {
    standWaiterRef.current?.();
    if (deckedRef.current || chatAvatarHeldRef.current || stoodNonceRef.current === store.get().selectionNonce) return undefined;
    if (!runtimeRef.current?.getPerfStats().admiral) return undefined;
    return new Promise((resolve) => {
      const finish = (): void => {
        window.clearTimeout(timer);
        if (standWaiterRef.current === finish) standWaiterRef.current = null;
        resolve();
      };
      const timer = window.setTimeout(finish, STAND_LIMIT_MS);
      standWaiterRef.current = finish;
    });
  }, [store]);

  const handleChatHopDrawn = useCallback((): void => {
    if (chatHopRef.current.phase !== "open" || chatHopRef.current.seq !== chatHopSeqRef.current) return;
    chatAvatarHeldRef.current = true;
    setChatAvatarHeld(true);
  }, []);

  const handleChatHopLanded = useCallback((): void => {
    if (chatHopRef.current.phase !== "open" || chatHopRef.current.seq !== chatHopSeqRef.current) return;
    const next = { phase: "idle" as const, seq: chatHopSeqRef.current, anchor: chatHopRef.current.anchor };
    chatHopRef.current = next;
    setChatHop(next);
    chatAvatarHeldRef.current = true;
    setChatAvatarHeld(true);
  }, []);

  const handleChatHopGone = useCallback((): void => {
    if (chatHopRef.current.phase !== "close" || chatHopRef.current.seq !== chatHopSeqRef.current) return;
    const next = { phase: "idle" as const, seq: chatHopSeqRef.current, anchor: null };
    chatHopRef.current = next;
    setChatHop(next);
    chatAvatarHeldRef.current = false;
    setChatAvatarHeld(false);
    if (!reducedMotion) {
      setClosingChat(false);
      return;
    }
    if (closeHideFrameRef.current) window.cancelAnimationFrame(closeHideFrameRef.current);
    // 축소 모션 닫기에서도 WebGL 제독이 다음 프레임에 복귀할 때까지 카드를 한 프레임 유지해 빈 순간을 막는다.
    closeHideFrameRef.current = window.requestAnimationFrame(() => {
      closeHideFrameRef.current = 0;
      if (chatHopRef.current.phase === "idle" && !chatAvatarHeldRef.current) setClosingChat(false);
    });
  }, [reducedMotion]);

  // 여는 순간의 제독 옆에 선다. 연 뒤에 제독을 옮겨도 대화창은 그 자리에 남는다.
  const [opened, setOpened] = useState(false);
  if (shown !== opened) {
    setOpened(shown);
    if (shown) {
      deckFrom.current = null;
      setAnchor(findAnchor());
      const active = document.activeElement;
      returnFocusRef.current = active instanceof HTMLElement && active !== document.body && !layerRef.current?.contains(active) ? active : null;
    }
  }

  // 화면 크기가 바뀌거나 구역 패널이 열려 제독이 비키면 곁에 붙은 퀵 입력만 따라간다. 채팅은 사람이 둔 자리를 지킨다.
  const isQuick = ui.form === "quick";
  useEffect(() => {
    if (!isQuick) return undefined;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setAnchor(findAnchor())));
    return () => cancelAnimationFrame(frame);
  }, [districtLeft, findAnchor, isQuick]);

  /** 일어난 일을 규칙에 넘기고, 접혔으면 초점을 쓰던 곳으로 돌려준다. */
  const send = useCallback((event: AdmiralTalkEvent) => {
    if (inWorld && event.type === "toggle-chat") {
      store.send({ type: "close" });
      theWorld?.openAdmiralCommandRoom();
      return;
    }
    const active = document.activeElement;
    const hadFocus = active === document.body || (active instanceof Node && layerRef.current?.contains(active) === true);
    const before = store.get().form;
    store.send(event);
    if (before === "away" || store.get().form !== "away") return;
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    if (hadFocus && admiralTalkReturnsFocus(event) && back?.isConnected) back.focus({ preventScroll: true });
  }, [inWorld, store, theWorld]);
  const close = useCallback(() => send({ type: "close" }), [send]);

  // 바깥 누름은 퀵 입력만 접는다. 누른 것은 막지 않는다. 월드에서는 빈 곳 끌기가 시점을 돌린다.
  useEffect(() => {
    if (!shown) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const { target } = event;
      if (!(target instanceof Element) || !target.isConnected) return;
      // 대화에서 연 메뉴와 창은 다른 층에 뜬다.
      if (layerRef.current?.contains(target) || getConsoleAreaPopupRoot()?.contains(target) || document.documentElement.hasAttribute("data-modal-open")) return;
      send({ type: "outside" });
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [send, shown]);

  const callbacks = useMemo<CompanionOverlayHostCallbacks>(() => ({
    onTalk: send,
    onStood(nonce) {
      stoodNonceRef.current = nonce;
      standWaiterRef.current?.();
    },
    onOpenFlow: () => openFleetFlow(),
    onResumeWriting: focusAdmiralComposer,
    onPositionChange(position, at) {
      rememberConsoleAdmiral(storage, { position });
      // 갑판을 놓은 자리가 화면 끝이면 제독은 조금 안쪽에 선다. 갑판에서 돌아갈 자리도 거기다.
      if (store.get().form === "deck") setAnchor(at);
    },
    onResetPosition() {
      rememberConsoleAdmiral(storage, { position: undefined, chatPosition: undefined });
      runtimeRef.current?.resetPosition();
    },
    onPreferencesChange(patch) {
      if (companion?.setPreferences) {
        companion.setPreferences(patch);
        return;
      }
      const current = readConsoleAdmiralMemory(storage.device.get(CONSOLE_ADMIRAL_KEY)).preferences;
      rememberConsoleAdmiral(storage, { preferences: { ...current, ...patch } });
    },
    onSnooze() {
      close();
      store.update({ hidden: true });
    },
  }), [close, companion, send, storage, store]);

  const roamConfig = useMemo(() => ({
    keepOut: (): readonly CompanionKeepOutRect[] => {
      const layer = layerRef.current;
      const area = layer?.parentElement;
      if (!layer || !area) return [];
      const origin = layer.getBoundingClientRect();
      const rects: CompanionKeepOutRect[] = [];
      // 가장자리에서는 배지가 몸의 한쪽으로 정렬되며 위쪽에서는 발 아래로 내려온다.
      const badges = layer.querySelector(".companion-notice-badges")?.getBoundingClientRect();
      const extraX = Math.max(0, (badges?.width ?? 0) - 22); // 가장 작은 몸도 반경 22px를 비운다.
      const extraY = badges ? badges.height + 6 : 0;
      for (const element of area.querySelectorAll(KEEP_OUT_SELECTOR)) {
        if (layer.contains(element) || element.closest("[inert]")) continue;
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        const log = element.matches(".group-chat-column") ? element.closest(".group-chat-log")?.getBoundingClientRect() : null;
        const district = element.matches(DISTRICT_CARD_SELECTOR);
        const top = Math.max(box.top, log?.top ?? origin.top, origin.top);
        const bottom = district ? origin.bottom : Math.min(box.bottom, log?.bottom ?? origin.bottom, origin.bottom);
        if (top >= bottom || box.right <= origin.left || box.left >= origin.right) continue;
        rects.push({
          left: box.left - origin.left - extraX, right: box.right - origin.left + extraX,
          top: top - origin.top - extraY, bottom: bottom - origin.top + extraY,
          firm: element.matches(FIRM_SELECTOR), content: element.matches(CONTENT_SELECTOR),
        });
      }
      return rects;
    },
  }), []);

  // 메뉴는 누르거나 키를 친 뒤에 열리고 닫힌다. 정해진 간격을 기다리면 그사이 메뉴를 누르려다 제독을 누른다.
  useEffect(() => {
    let timer = 0;
    const onInput = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => runtimeRef.current?.leaveKeepOut(), 60);
    };
    window.addEventListener("click", onInput, true);
    window.addEventListener("keyup", onInput, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("click", onInput, true);
      window.removeEventListener("keyup", onInput, true);
    };
  }, []);

  // 아무 데도 초점이 없을 때의 Esc도 대화창을 닫는다. 월드에서는 Esc가 월드의 몫이라 대화창 안에서만 듣는다.
  useEffect(() => {
    if (!shown || inWorld) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      const focused = document.activeElement;
      if (focused !== null && focused !== document.body && !layerRef.current?.contains(focused)) return;
      if (!admiralChatShouldClose(event, layerRef.current, getConsoleAreaPopupRoot())) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, inWorld, shown]);

  if (!hasArea) return null;
  if (worldOnly) {
    // 갑판이 닫혀 있어도 빈 층을 남겨 월드 제독 앵커와 구역 패널 자리(districtLeft)를 잴 수 있게 한다.
    // .console-admiral-layer는 pointer-events: none이라 닫혀 있을 때 월드 클릭을 막지 않는다.
    return (
      <div
        ref={layerRef}
        className="console-admiral-layer"
        onKeyDown={(event) => { if (inWorld && (event.key === "Enter" || event.key === " ")) event.stopPropagation(); }}
      >
        {decked && !filming ? (
          <AdmiralDeck
            key={server.id}
            language={language}
            tone={theme}
            open={planning}
            area={deckArea}
            anchor={anchor}
            from={deckFrom.current}
            onTalk={send}
            onGone={() => {
              setDecked(false);
              setPlaced(null);
            }}
            onOpenFlow={openFleetFlow}
            onMove={(next, dragging) => {
              if (dragging) return;
              setAnchor(next);
            }}
          />
        ) : null}
      </div>
    );
  }
  const floatingVisible =
    !ui.hidden
    && !filming
    && (handoffPhase === "console" || (handoffPhase === "to-world" && worldHopHoldingFloating));
  const showPopover = !planning && (((shown || closingQuick) && !wantsWorld) || closingChat || fadingChat);
  const popoverTalk = closingChat || fadingChat ? lastChatTalkRef.current : closingQuick ? lastQuickTalkRef.current : ui;
  const still = !floatingVisible || decked || chatAvatarHeld ? null : (
    <StillAdmiral
      area={workArea}
      keepOut={roamConfig.keepOut}
      initialPosition={memory.position}
      chatOpen={shown}
      language={language}
      onPress={() => send({ type: "press" })}
      onMoved={(position) => rememberConsoleAdmiral(storage, { position })}
    />
  );
  return (
    <div
      ref={layerRef}
      className="console-admiral-layer"
      // 월드는 창 전체의 Enter와 스페이스를 듣는다. 제독을 누르는 키는 넘기지 않는다.
      onKeyDown={(event) => { if (inWorld && (event.key === "Enter" || event.key === " ")) event.stopPropagation(); }}
    >
      <div
        ref={hopElRef}
        className="console-admiral-hop-actor"
        data-testid="console-admiral-hop"
        data-hop-phase={handoffPhase}
        data-avatar-occluded={hopVisible ? undefined : "true"}
        aria-hidden="true"
        style={{
          width: WORLD_HOP_CANVAS_SIZE_PX,
          height: WORLD_HOP_FOOT_Y_PX,
          marginLeft: -Math.round(WORLD_HOP_CANVAS_SIZE_PX / 2),
          marginTop: -WORLD_HOP_FOOT_Y_PX,
          visibility: hopVisible ? "visible" : "hidden",
        }}
      >
        {hopVisible ? (
          <AdmiralAvatar
            state={starState}
            size={WORLD_HOP_CANVAS_SIZE_PX}
            decorative
            testId="console-admiral-hop-avatar"
          />
        ) : null}
      </div>
      {decked && !filming ? (
        <AdmiralDeck
          key={server.id}
          language={language}
          tone={theme}
          open={planning}
          area={deckArea}
          anchor={anchor}
          from={deckFrom.current}
          onTalk={send}
          handover={deckHandover}
          onGone={() => {
            if (deckHandover === "waits") setDeckFolded(true);
            else setDecked(false);
            setPlaced(null);
            requestAnimationFrame(() => runtimeRef.current?.leaveKeepOut());
          }}
          onOpenFlow={openFleetFlow}
          onMove={(next, dragging) => {
            if (dragging) return;
            setAnchor(next);
            if (!inWorld) {
              setPlaced(next);
              // 3D를 그릴 수 없으면 걷힌 뒤에 서는 제독이 저장한 자리를 읽는다.
              if (!canDrawAdmiral3d()) rememberConsoleAdmiral(storage, { position: { xRatio: next.x / width, yRatio: (next.y + (next.actorSize ?? 44) / 2) / height } });
            }
          }}
        />
      ) : null}
      {showPopover ? (
        <ConsoleAdmiralPopover
          server={server}
          talk={popoverTalk}
          onTalk={send}
          onQuickBounds={noteQuickBounds}
          onQuickOccupied={setQuickOccupied}
          language={language}
          theWorld={inWorld ? theWorld : null}
          area={popoverArea}
          anchor={anchor}
          initialSize={memory.chatSize}
          initialPosition={memory.chatPosition}
          onPlaced={(placed) => rememberConsoleAdmiral(storage, placed)}
          onClose={close}
          outerRef={popoverRef}
          closing={closingChat || fadingChat}
          quickClosing={closingQuick}
          fading={fadingChat}
          hideClosingAvatars={closingChat && !chatAvatarHeld}
        />
      ) : null}
      <CompanionChatHop
        shellRef={popoverRef}
        request={chatHopRequest}
        admiralFace={admiralFace}
        onLeaving={handleChatHopLeaving}
        onDrawn={handleChatHopDrawn}
        onLanded={handleChatHopLanded}
        onGone={handleChatHopGone}
      />
      {canDrawAdmiral3d() ? (
        <FeatureErrorBoundary fallback={still}>
          <CompanionOverlayStage
            pointerTarget="actor"
            menuToggles={companion ? DESKTOP_TOGGLES : WEB_TOGGLES}
            homeConnectionId={server.id}
            serverConnectionId={server.id}
            connections={connections}
            workArea={workArea}
            bubbleArea={bubbleArea}
            visible={floatingVisible}
            onDeck={decked || chatAvatarHeld}
            theme={theme}
            locale={language}
            talk={ui}
            quickBounds={quickBounds}
            quickOccupied={quickOccupied}
            placed={placed}
            initialPosition={memory.position}
            behaviorPreferences={preferences}
            batteryStillActive={shared?.batteryStillActive === true}
            reducedMotion={display?.lightMotion === true}
            avatarFuzz={display?.avatarFuzz ?? currentAvatarFuzz()}
            transport={transport}
            callbacks={callbacks}
            roamConfig={roamConfig}
            onRuntimeReady={(runtime) => { runtimeRef.current = runtime; }}
            onSourceReady={(source) => { sourceRef.current = source; }}
          />
        </FeatureErrorBoundary>
      ) : still}
    </div>
  );
}
