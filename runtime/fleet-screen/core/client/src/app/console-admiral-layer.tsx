import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getConsoleAreaPopupRoot, useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import type { CompanionPlacementAnchor } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { admiralChatShouldClose } from "./companion-chat-escape.js";
import type { CompanionAdmiralSource } from "../../../../features/companion/client/companion-admiral-source.js";
import type { Companion3dRuntimeHandle } from "../../../../features/companion/client/companion-3d-runtime.js";
import { CompanionOverlayStage, type CompanionMenuToggle } from "../../../../features/companion/client/companion-overlay-stage.js";
import { computeSafeRoamBounds, resolveDefaultPosition, type CompanionKeepOutRect } from "../../../../features/companion/client/companion-roam-simulation.js";
import type { CompanionChatRequest, CompanionOverlayHostCallbacks, CompanionWorkArea } from "../../../../features/companion/shared/companion-types.js";
import { useDeviceDisplaySettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { getWorldStoreSnapshot, subscribeWorldStore } from "../../../../features/the-world/client/world-store.js";
import { currentAvatarFuzz } from "../../../../features/workspace/client/components/mongle-3d-renderer.js";
import { useConsoleState } from "../hooks/use-store.js";
import { useConsoleLocale } from "../i18n/index.js";
import { openAdmiralPlanningInConsole } from "../integration/admiral-planning.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import { useOptionalSlotValue, useScreenSlots, useScreenStorage } from "../runtime/screen-context.js";
import { CONSOLE_ADMIRAL_KEY } from "../runtime/screen-storage.js";
import type { ServerStore } from "../runtime/server-store.js";
import type { CompanionChatSelection, CompanionChatTarget, CompanionChatTargetStore } from "./companion-chat-target.js";
import { canDrawAdmiral3d, StillAdmiral } from "./console-admiral-still.js";
import { ConsoleAdmiralPopover } from "./console-admiral-popover.js";
import { readConsoleAdmiralMemory, rememberConsoleAdmiral } from "./console-admiral-memory.js";
import { createConsoleCompanionTransport } from "./console-admiral-transport.js";
import "./console-admiral.css";

/** 왼쪽 위에 뜨는 업데이트 말풍선. 사람이 제독을 그 자리에 놓았어도 비켜선다. */
const UPDATE_NOTICE_SELECTOR = ".command-band-update-bubble";
/** 제독보다 아래에 그려지는 펼친 메뉴. 팝업 뿌리에 뜨는 것은 이미 제독 위에 있어 넣지 않는다. */
const OPEN_MENU_SELECTOR = ".console-shell [role='menu'], .the-world-debug-popover, .the-world-quick-menu";
/** 사람이 놓은 자리여도 비켜서는 것. */
const FIRM_SELECTOR = `${UPDATE_NOTICE_SELECTOR}, ${OPEN_MENU_SELECTOR}`;
/** 제독이 스스로는 가리지 않는 것. 입력창과 보내기 단추, 목표 흐름, 알림, 월드의 지도와 도구 줄이다. */
const KEEP_OUT_SELECTOR = [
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

export default function ConsoleAdmiralLayer({ server, store, ui, open }: {
  readonly server: ServerStore;
  readonly store: CompanionChatTargetStore<{ readonly hidden: boolean }>;
  readonly ui: ConsoleAdmiralUi;
  readonly open: (target: Omit<CompanionChatTarget, "open" | "connectionId" | "notice"> & Pick<CompanionChatRequest, "notice">) => void;
}) {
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
  const [anchor, setAnchor] = useState<CompanionPlacementAnchor | null>(null);
  /** 입안 무대 안에도 제독이 서므로, 그동안 화면 위의 제독은 내린다. 바탕화면과 같다. */
  const [planning, setPlanning] = useState(false);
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

  const findAnchor = useCallback((): CompanionPlacementAnchor => {
    const drawn = runtimeRef.current?.getPerfStats().admiral;
    if (drawn) return { x: drawn.hitX, y: drawn.hitY, actorSize: drawn.actorSizePx };
    const button = layerRef.current?.querySelector<HTMLElement>(".console-admiral-still");
    if (button) return { x: button.offsetLeft + button.offsetWidth / 2, y: button.offsetTop + button.offsetHeight / 2, actorSize: button.offsetHeight };
    const bounds = computeSafeRoamBounds(width, height, preferences.actorSize);
    return { ...resolveDefaultPosition(bounds), actorSize: bounds.actorSizePx };
  }, [height, preferences.actorSize, width]);

  // 여는 순간의 제독 옆에 선다. 연 뒤에 제독을 옮겨도 대화창은 그 자리에 남는다.
  const [opened, setOpened] = useState(false);
  if (ui.open !== opened) {
    setOpened(ui.open);
    if (ui.open) {
      setAnchor(findAnchor());
      const active = document.activeElement;
      returnFocusRef.current = active instanceof HTMLElement && active !== document.body && !layerRef.current?.contains(active) ? active : null;
    }
  }

  const close = useCallback(() => {
    const active = document.activeElement;
    const hadFocus = active === document.body || (active instanceof Node && layerRef.current?.contains(active) === true);
    store.setTarget({ open: false, connectionId: server.id });
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    if (hadFocus && back?.isConnected) back.focus({ preventScroll: true });
  }, [server.id, store]);

  const callbacks = useMemo<CompanionOverlayHostCallbacks>(() => ({
    onOpenChat({ openAsk, openMode, notice }) {
      if (openMode === "plan" && theWorld?.getContext() === "world") {
        openAdmiralPlanningInConsole();
        return;
      }
      // 열린 채 제독을 다시 누르면 닫는다. 배지와 메뉴는 고른 것을 보인다.
      if (store.get().open && openMode === undefined) close();
      else open({ openAsk, ...(openMode ? { openMode } : {}), ...(notice ? { notice } : {}) });
    },
    onPositionChange: (position) => rememberConsoleAdmiral(storage, { position }),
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
  }), [close, companion, open, storage, store, theWorld]);

  const roamConfig = useMemo(() => ({
    keepOut: (): readonly CompanionKeepOutRect[] => {
      const layer = layerRef.current;
      const area = layer?.parentElement;
      if (!layer || !area) return [];
      const origin = layer.getBoundingClientRect();
      const rects: CompanionKeepOutRect[] = [];
      for (const element of area.querySelectorAll(KEEP_OUT_SELECTOR)) {
        if (layer.contains(element)) continue;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        rects.push({ left: box.left - origin.left, top: box.top - origin.top, right: box.right - origin.left, bottom: box.bottom - origin.top, firm: element.matches(FIRM_SELECTOR) });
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
    if (!ui.open || inWorld) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      const focused = document.activeElement;
      if (focused !== null && focused !== document.body && !layerRef.current?.contains(focused)) return;
      if (!admiralChatShouldClose(event, layerRef.current, getConsoleAreaPopupRoot(), store.planning())) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, inWorld, store, ui.open]);

  if (width <= 0 || height <= 0) return null;
  const still = ui.hidden || filming || planning ? null : (
    <StillAdmiral
      area={workArea}
      initialPosition={memory.position}
      chatOpen={ui.open}
      language={language}
      onPress={() => ui.open ? close() : open({})}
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
      {ui.open ? (
        <ConsoleAdmiralPopover
          server={server}
          store={store}
          ui={ui}
          language={language}
          theWorld={inWorld ? theWorld : null}
          area={workArea}
          anchor={anchor}
          initialSize={memory.chatSize}
          initialPosition={memory.chatPosition}
          onPlanning={setPlanning}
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
            visible={!ui.hidden && !filming && !planning}
            theme={theme}
            locale={language}
            chatOpen={ui.open}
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
