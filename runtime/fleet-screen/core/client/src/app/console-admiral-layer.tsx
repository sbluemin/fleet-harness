import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getConsoleAreaPopupRoot, useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { admiralTalkReturnsFocus, type AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import {
  COMPANION_CHAT_MIN_WIDTH,
  type CompanionBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { admiralChatShouldClose } from "./companion-chat-escape.js";
import { focusAdmiralComposer } from "../../../../features/admiral/client/admiral-state.js";
import { AdmiralDeck } from "../../../../features/admiral/client/deck/admiral-deck.js";
import type { CompanionAdmiralSource } from "../../../../features/companion/client/companion-admiral-source.js";
import type { Companion3dRuntimeHandle } from "../../../../features/companion/client/companion-3d-runtime.js";
import { CompanionOverlayStage, type CompanionMenuToggle } from "../../../../features/companion/client/companion-overlay-stage.js";
import { computeSafeRoamBounds, resolveDefaultPosition, type CompanionKeepOutRect } from "../../../../features/companion/client/companion-roam-simulation.js";
import type { CompanionOverlayHostCallbacks, CompanionWorkArea } from "../../../../features/companion/shared/companion-types.js";
import { useDeviceDisplaySettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { getWorldStoreSnapshot, subscribeWorldStore } from "../../../../features/the-world/client/world-store.js";
import { currentAvatarFuzz } from "../../../../features/workspace/client/components/mongle-3d-renderer.js";
import { useConsoleState } from "../hooks/use-store.js";
import { useConsoleLocale } from "../i18n/index.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import { useOptionalSlotValue, useScreenSlots, useScreenStorage } from "../runtime/screen-context.js";
import { CONSOLE_ADMIRAL_KEY } from "../runtime/screen-storage.js";
import type { ServerStore } from "../runtime/server-store.js";
import type { AdmiralTalkStore, CompanionChatSelection } from "./companion-chat-target.js";
import { openFleetFlow } from "../integration/fleet-flow.js";
import { canDrawAdmiral3d, StillAdmiral } from "./console-admiral-still.js";
import { ConsoleAdmiralPopover } from "./console-admiral-popover.js";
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

const subscribeNothing = (): (() => void) => () => undefined;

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

export default function ConsoleAdmiralLayer({ server, store, ui }: {
  readonly server: ServerStore;
  readonly store: AdmiralTalkStore<{ readonly hidden: boolean }>;
  readonly ui: ConsoleAdmiralUi;
}) {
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
  const theWorld = useProvidedFeatureRegistry()?.theWorld ?? null;
  const inWorld = useSyncExternalStore(
    theWorld?.subscribeContext ?? subscribeNothing,
    () => theWorld?.getContext() === "world",
  );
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
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  const sourceRef = useRef<CompanionAdmiralSource | null>(null);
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

  // 갑판이 열려 있는 동안 월드 안 3D 제독도 숨겨 갑판 위 제독과 둘로 보이지 않게 한다.
  useEffect(() => {
    if (!inWorld || !decked) return undefined;
    theWorld?.setAdmiralHandoffHidden(true);
    return () => {
      theWorld?.setAdmiralHandoffHidden(false);
    };
  }, [decked, inWorld, theWorld]);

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
    if (drawn) return { x: drawn.hitX, y: drawn.hitY, actorSize: drawn.actorSizePx };
    const button = layerRef.current?.querySelector<HTMLElement>(".console-admiral-still");
    if (button) return { x: button.offsetLeft + button.offsetWidth / 2, y: button.offsetTop + button.offsetHeight / 2, actorSize: button.offsetHeight };
    const bounds = computeSafeRoamBounds(width, height, preferences.actorSize);
    return { ...resolveDefaultPosition(bounds), actorSize: bounds.actorSizePx };
  }, [height, inWorld, preferences.actorSize, theWorld, width]);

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

  if (width <= 0 || height <= 0) return null;
  const still = ui.hidden || filming || decked ? null : (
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
      {shown && !planning ? (
        <ConsoleAdmiralPopover
          server={server}
          talk={ui}
          onTalk={send}
          onQuickBounds={noteQuickBounds}
          language={language}
          theWorld={inWorld ? theWorld : null}
          area={popoverArea}
          anchor={anchor}
          initialSize={memory.chatSize}
          initialPosition={memory.chatPosition}
          onPlaced={(placed) => rememberConsoleAdmiral(storage, placed)}
          onClose={close}
        />
      ) : null}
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
            visible={!ui.hidden && !filming}
            onDeck={decked}
            theme={theme}
            locale={language}
            talk={ui}
            quickBounds={quickBounds}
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
