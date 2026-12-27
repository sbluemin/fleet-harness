import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";

import { waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { bindAdmiralChat, setAdmiralComposing, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { bindFlowWindow, closeCommandBoard, isCommandBoardOpen } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalSlotValue } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { createAdmiralTalkStore } from "./companion-chat-target.js";
import { leaveWorldForFlow, readCenterScreen, returnToWorldFromFlow } from "./flow-world-return.js";

/** three.js와 대화창은 첫 화면이 선 뒤에 읽는다. */
const ConsoleAdmiralLayer = lazy(() => import("./console-admiral-layer.js"));
const ConsoleFlowDoor = lazy(() => import("./console-flow-door.js"));

const subscribeNothing = (): (() => void) => () => undefined;

/** 더 월드 DOM이 사라지거나 숨은 뒤 화면에 그려지기를 기다리는 최대 시간(ms). rAF가 멈춰도 제독이 계속 숨은 채 남지 않게 한다. */
const WORLD_PAINT_OUT_FAILSAFE_MS = 240;
const WORLD_DOM_WAIT_MAX_FRAMES = 6;

const isWorldStageStillVisibleInDom = (): boolean =>
  typeof document !== "undefined" && document.querySelector(".the-world-root:not(.is-suspended)") !== null;

/**
 * 더 월드 화면이 DOM에서 내려가고 실제로 콘솔 창에 그려진 뒤에 `onDone`을 부른다.
 * 창이 가려져(`document.hidden`) rAF가 멈추거나 대기 한도가 지나면 즉시 풀어 제독이 숨은 채 남지 않게 한다.
 */
function waitWorldPaintedOut(onDone: () => void): () => void {
  if (
    typeof document === "undefined"
    || document.hidden
    || typeof window === "undefined"
    || typeof window.requestAnimationFrame !== "function"
  ) {
    onDone();
    return () => undefined;
  }
  let done = false;
  let domFrameId = 0;
  let cancelPresented: (() => void) | null = null;
  let domWaitLeft = WORLD_DOM_WAIT_MAX_FRAMES;

  const cleanup = (): void => {
    window.clearTimeout(failsafeTimer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (domFrameId !== 0) {
      window.cancelAnimationFrame(domFrameId);
      domFrameId = 0;
    }
    cancelPresented?.();
    cancelPresented = null;
  };

  const finish = (): void => {
    if (done) return;
    done = true;
    cleanup();
    onDone();
  };

  const onVisibilityChange = (): void => {
    if (document.hidden) finish();
  };

  const failsafeTimer = window.setTimeout(finish, WORLD_PAINT_OUT_FAILSAFE_MS);
  document.addEventListener("visibilitychange", onVisibilityChange);

  const waitPresent = (): void => {
    if (done) return;
    const host = document.body ?? document.documentElement;
    if (!host) {
      finish();
      return;
    }
    cancelPresented = waitPresentedThen(host, finish);
  };

  const waitDomCleared = (): void => {
    domFrameId = 0;
    if (done) return;
    if (!isWorldStageStillVisibleInDom() || domWaitLeft <= 0) {
      waitPresent();
      return;
    }
    domWaitLeft -= 1;
    domFrameId = window.requestAnimationFrame(waitDomCleared);
  };

  if (isWorldStageStillVisibleInDom()) {
    domFrameId = window.requestAnimationFrame(waitDomCleared);
  } else {
    waitPresent();
  }

  return () => {
    if (done) return;
    done = true;
    cleanup();
  };
}

const readDocVisible = (): boolean => (typeof document === "undefined" ? true : !document.hidden);
const subscribeDocVisible = (listener: () => void): (() => void) => {
  if (typeof document === "undefined") return () => undefined;
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

/**
 * 콘솔 안의 제독.
 * - 브라우저(또는 옛 데스크톱 앱)에서는 콘솔 화면 위에 제독 아바타와 대화창을 그대로 세운다.
 * - 상시 컴패니언을 제공하는 데스크톱 앱(`companion.alwaysOn`)에서는 떠 있는 콘솔 제독을 걷고,
 *   ⌘B·검색·링크·대화·입안을 바탕화면 컴패니언 창으로 잇되 더 월드 안의 사령실·갑판 연동만 남긴다.
 */
export function ConsoleAdmiralHost() {
  const server = useOptionalActiveServerStore();
  const status = useOptionalSlotValue(server?.connection.status ?? null, "closed");
  const settings = useGlobalSettingsStore().state;
  const enabled = settings?.experiments.admiral === true;
  const legacyNoAdmiral = Boolean(settings && !enabled);
  const legacyNoAdmiralRef = useRef(legacyNoAdmiral);
  legacyNoAdmiralRef.current = legacyNoAdmiral;
  const slots = useOptionalScreenSlots();
  const rawCompanion = slots?.shell.companion ?? null;
  const desktopCompanion = rawCompanion?.alwaysOn === true ? rawCompanion : null;
  const theWorld = useProvidedFeatureRegistry()?.theWorld ?? null;
  const inWorld = useSyncExternalStore(
    theWorld?.subscribeContext ?? subscribeNothing,
    () => theWorld?.getContext() === "world",
    () => false,
  );
  const docVisible = useSyncExternalStore(subscribeDocVisible, readDocVisible, () => true);
  const { installed } = useAdmiralSnapshot();
  /** 숨김은 저장하지 않는다. 다시 열거나 콘솔을 새로 고치면 돌아온다. */
  const [store] = useState(() => createAdmiralTalkStore({ hidden: false }));
  const ui = useSyncExternalStore(store.subscribe, store.get, store.get);
  const connectionId = server?.id ?? null;
  const connectionIdRef = useRef(connectionId);
  connectionIdRef.current = connectionId;
  const serverRef = useRef<ServerStore | null>(server);
  serverRef.current = server;
  const reachable = server !== null && (status === "open" || status === "reconnecting");
  const reachableRef = useRef(reachable);
  reachableRef.current = reachable;
  const lastServer = useRef<ServerStore | null>(null);
  const inWorldRef = useRef(inWorld);
  inWorldRef.current = inWorld;
  const prevInWorldRef = useRef(inWorld);
  const worldRevealCancelRef = useRef<(() => void) | null>(null);
  const flowRevealCancelRef = useRef<(() => void) | null>(null);

  // 가려졌던 더 월드 창이 다시 드러나면 React 렌더를 기다리지 않고 visibilitychange에서 즉시 오버레이를 내린다.
  useEffect(() => {
    if (!desktopCompanion?.setWorldVisible || typeof document === "undefined") return undefined;
    const onVisibility = (): void => {
      const worldNow = theWorld?.getContext() === "world";
      if (!document.hidden && worldNow) {
        worldRevealCancelRef.current?.();
        worldRevealCancelRef.current = null;
        flowRevealCancelRef.current?.();
        flowRevealCancelRef.current = null;
        desktopCompanion.setWorldVisible?.(true, true);
      } else if (document.hidden) {
        worldRevealCancelRef.current?.();
        worldRevealCancelRef.current = null;
        desktopCompanion.setWorldVisible?.(false, worldNow);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [desktopCompanion, theWorld]);

  // 더 월드가 화면에 보이는 동안(diving·open·escaping, 창이 가려지지 않았을 때)만 바탕화면 제독이 물러난다.
  // 월드에서 나올 때는 월드가 걷힌 콘솔 화면이 실제로 그려진 뒤에 오버레이를 띄워 두 제독이 겹치지 않게 한다.
  useEffect(() => {
    if (!desktopCompanion?.setWorldVisible) return undefined;
    const wasInWorld = prevInWorldRef.current;
    prevInWorldRef.current = inWorld;
    worldRevealCancelRef.current?.();
    worldRevealCancelRef.current = null;
    if (inWorld && docVisible) {
      flowRevealCancelRef.current?.();
      flowRevealCancelRef.current = null;
      desktopCompanion.setWorldVisible(true, true);
      return undefined;
    }
    if (!docVisible) {
      desktopCompanion.setWorldVisible(false, inWorld);
      return undefined;
    }
    if (wasInWorld && !inWorld) {
      const cancel = waitWorldPaintedOut(() => {
        if (worldRevealCancelRef.current === cancel) worldRevealCancelRef.current = null;
        if (theWorld?.getContext() === "world" && !document.hidden) return;
        desktopCompanion.setWorldVisible?.(false, false);
      });
      worldRevealCancelRef.current = cancel;
      return () => {
        if (worldRevealCancelRef.current === cancel) worldRevealCancelRef.current = null;
        cancel();
      };
    }
    desktopCompanion.setWorldVisible(false, false);
    return undefined;
  }, [desktopCompanion, docVisible, inWorld, theWorld]);

  useEffect(() => () => {
    worldRevealCancelRef.current?.();
    worldRevealCancelRef.current = null;
    flowRevealCancelRef.current?.();
    flowRevealCancelRef.current = null;
    desktopCompanion?.setWorldVisible?.(false, false);
  }, [desktopCompanion]);

  useEffect(() => {
    const previous = lastServer.current;
    lastServer.current = server;
    const { connectionId: before } = store.get();
    if (before === connectionId) return;
    // 플로우를 보다가 서버를 바꾸면 그 서버로 돌아와도 대화부터 보인다.
    if (previous) closeCommandBoard(previous);
    // 다른 서버에서 고른 것과 기다리던 답은 지금 서버의 제독에게 넘기지 않는다. 대화창은 열어 두고 대화부터 보인다.
    if (before !== null) store.send({ type: "server" });
    store.update({ connectionId });
  }, [connectionId, server, store]);

  useEffect(() => bindAdmiralChat(({ openMode, notice }) => {
    const worldOpen = theWorld?.getContext() === "world";
    if (openMode === "deck") {
      if (desktopCompanion && !worldOpen) {
        void desktopCompanion.openChat?.({
          ...(connectionIdRef.current ? { connectionId: connectionIdRef.current } : {}),
          openMode: "deck",
        });
        return;
      }
      if (!worldOpen) store.update({ hidden: false });
      store.send({ type: "planning", on: true });
      return;
    }
    if (worldOpen) {
      if (openMode === "plan") setAdmiralComposing("plan");
      theWorld?.openAdmiralCommandRoom();
      return;
    }
    if (desktopCompanion?.openChat) {
      void desktopCompanion.openChat({
        ...(connectionIdRef.current ? { connectionId: connectionIdRef.current } : {}),
        ...(openMode ? { openMode } : {}),
        ...(notice ? { notice } : {}),
      });
      return;
    }
    store.update({ hidden: false });
    store.send({ type: "chat", ...(openMode ? { mode: openMode } : {}), ...(notice ? { notice } : {}) });
  }), [desktopCompanion, store, theWorld]);

  // 플로우는 이 대화창(또는 상시 컴패니언 대화창) 안에 선다. ⌘B, 검색, 링크가 플로우를 열면 창을 띄운다.
  useEffect(() => {
    const isCompanionFlowOpenForCurrentServer = (): boolean => {
      if (!desktopCompanion || legacyNoAdmiralRef.current) return false;
      if (desktopCompanion.flowOpen?.get() !== true) return false;
      if (!desktopCompanion.flowConnectionId) return true;
      return desktopCompanion.flowConnectionId.get() === connectionIdRef.current;
    };
    return bindFlowWindow({
      canShow: () => reachableRef.current,
      isShown: () => {
        if (desktopCompanion && !legacyNoAdmiralRef.current) {
          return isCompanionFlowOpenForCurrentServer();
        }
        return store.get().form === "chat";
      },
      isFlowOpen: () => isCompanionFlowOpenForCurrentServer(),
      // 사람이 숨긴 제독은 숨긴 채 창만 띄운다.
      show: (request) => {
        flowRevealCancelRef.current?.();
        flowRevealCancelRef.current = null;
        const fromWorld = theWorld?.getContext() === "world";
        if (fromWorld) leaveWorldForFlow();
        if (desktopCompanion?.openFlow && !legacyNoAdmiralRef.current) {
          const targetServer = serverRef.current;
          const targetConnectionId = connectionIdRef.current;
          const dispatchOpenFlow = (): void => {
            worldRevealCancelRef.current?.();
            worldRevealCancelRef.current = null;
            desktopCompanion.setWorldVisible?.(false, false);
            void desktopCompanion.openFlow!({
              ...(targetConnectionId ? { connectionId: targetConnectionId } : {}),
              ...(request ?? {}),
            }).then((result) => {
              if (result?.ok) return;
              if (targetServer) closeCommandBoard(targetServer);
              returnToWorldFromFlow();
            }, () => {
              if (targetServer) closeCommandBoard(targetServer);
              returnToWorldFromFlow();
            });
          };
          // 더 월드에서 플로우를 열 때는 월드가 걷힌 콘솔 화면이 그려진 뒤에 오버레이와 플로우 창을 연다.
          if (fromWorld && typeof document !== "undefined" && !document.hidden) {
            const cancel = waitWorldPaintedOut(() => {
              if (flowRevealCancelRef.current === cancel) flowRevealCancelRef.current = null;
              if (theWorld?.getContext() === "world") {
                if (targetServer) closeCommandBoard(targetServer);
                return;
              }
              dispatchOpenFlow();
            });
            flowRevealCancelRef.current = cancel;
            return;
          }
          dispatchOpenFlow();
          return;
        }
        if (store.get().form !== "chat") store.send({ type: "flow" });
      },
      close: () => {
        flowRevealCancelRef.current?.();
        flowRevealCancelRef.current = null;
        if (desktopCompanion?.closeFlow && !legacyNoAdmiralRef.current) {
          desktopCompanion.closeFlow();
          return;
        }
        store.send({ type: "close" });
      },
    });
  }, [desktopCompanion, store, theWorld]);

  // 컴패니언 창이 닫히면 콘솔 창의 플로우 상태와 더 월드 복귀 길을 마무리한다.
  useEffect(() => {
    if (!desktopCompanion?.onFlowClosed) return undefined;
    return desktopCompanion.onFlowClosed(() => {
      if (serverRef.current) closeCommandBoard(serverRef.current);
      returnToWorldFromFlow();
    });
  }, [desktopCompanion]);

  // 서버와 이을 수 없으면 창이 제독과 함께 물러난다. 다시 이어지면 보던 플로우가 그대로 돌아오되,
  // 그사이 사람이 다른 화면이나 월드로 옮겼으면 띄우지 않는다.
  const leftScreen = useRef<string | null>(null);
  useEffect(() => {
    if (!server) return;
    if (!reachable) {
      leftScreen.current ??= isCommandBoardOpen(server) && store.get().form === "chat" ? readCenterScreen() : null;
      return;
    }
    const left = leftScreen.current;
    leftScreen.current = null;
    if (left === null || (left === readCenterScreen() && theWorld?.getContext() !== "world")) return;
    closeCommandBoard(server);
    store.send({ type: "close" });
  }, [reachable, server, store, theWorld]);

  if (!server || !reachable) return null;
  // 제독을 모르는 옛 서버에는 플로우만 든 창과 그 창을 여는 단추를 세운다.
  if (legacyNoAdmiral) {
    return (
      <FeatureErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <ConsoleFlowDoor key={server.id} server={server} store={store} ui={ui} />
        </Suspense>
      </FeatureErrorBoundary>
    );
  }
  if (!enabled || !installed) return null;
  return (
    <FeatureErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <ConsoleAdmiralLayer key={server.id} server={server} store={store} ui={ui} worldOnly={desktopCompanion !== null} />
      </Suspense>
    </FeatureErrorBoundary>
  );
}
