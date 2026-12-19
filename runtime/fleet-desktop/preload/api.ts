/**
 * 샌드박스 preload 브리지 API 조립기.
 *
 * `contextBridge.exposeInMainWorld("fleetDesktop", api)`로 노출할 객체만 만든다.
 * - 도메인 1단 묶음(`bootstrap`, `shell.*`, `on.*`)으로 고정 동작·구독 함수만 낸다.
 * - `ipcRenderer`, 범용 `invoke(name, ...)`, 범용 `send(name, ...)`, 범용 `on(name, ...)`은
 *   절대 노출하지 않는다.
 * - Node 빌트인·DOM을 가져오지 않아 Electron 없이 단위 테스트로 검증할 수 있다.
 */

import { CHROME_BRIDGE_ACTIONS, CHROME_BRIDGE_TOPICS } from "../bridge/chrome.js";
import {
  COMPANION_BRIDGE_ACTIONS,
  COMPANION_BRIDGE_EVENTS,
  type CompanionChatBootstrapData,
  type CompanionOverlayBootstrapData,
} from "../bridge/companion.js";
import { CONNECTIONS_BRIDGE_ACTIONS, CONNECTIONS_BRIDGE_EVENTS } from "../bridge/connections.js";
import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  DESKTOP_BRIDGE_DOMAINS,
  DESKTOP_BRIDGE_EVENTS,
  PAGES_BRIDGE_ACTIONS,
  POPUPS_BRIDGE_ACTIONS,
  type DesktopBootstrapData,
  type DesktopBridgeEventTopic,
  type DesktopPreloadApi,
  type DetachedWindowBootstrapData,
} from "../bridge/index.js";

export interface PreloadIpcClient {
  sendSync(channel: string): unknown;
  invoke(channel: string, action: string, args: unknown): Promise<unknown>;
  on(channel: string, listener: (_event: unknown, envelope: unknown) => void): unknown;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return value;
}

function isDetachedWindowBootstrap(value: unknown): value is DetachedWindowBootstrapData {
  return (
    typeof value === "object"
    && value !== null
    && (value as { readonly document?: unknown }).document === "browser-window"
  );
}

function isCompanionOverlayBootstrap(value: unknown): value is CompanionOverlayBootstrapData {
  return (
    typeof value === "object"
    && value !== null
    && (value as { readonly document?: unknown }).document === "companion-overlay"
  );
}

function isCompanionChatBootstrap(value: unknown): value is CompanionChatBootstrapData {
  return (
    typeof value === "object"
    && value !== null
    && (value as { readonly document?: unknown }).document === "companion-chat"
  );
}

const DETACHED_WINDOW_TOPICS: ReadonlyArray<{ readonly topic: string; readonly method: string }> = [
  { topic: CHROME_BRIDGE_TOPICS.snapshot, method: "chromeSnapshot" },
  { topic: CHROME_BRIDGE_TOPICS.presenceEvent, method: "chromePresenceEvent" },
  { topic: "shell.titleBarCutoutsChanged", method: "titleBarCutoutsChanged" },
  { topic: "detached.themeChanged", method: "themeChanged" },
  { topic: "detached.localeChanged", method: "localeChanged" },
  { topic: "detached.fontsScaleChanged", method: "fontsScaleChanged" },
];

const COMPANION_OVERLAY_TOPICS: ReadonlyArray<{ readonly topic: string; readonly method: string }> = [
  { topic: COMPANION_BRIDGE_EVENTS["companion.stateChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.stateChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.displayChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.displayChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.chatTargetChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.chatTargetChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.themeChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.themeChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.localeChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.localeChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.commodoreGiftsChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.commodoreGiftsChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.appearanceInvalidated"].topic, method: COMPANION_BRIDGE_EVENTS["companion.appearanceInvalidated"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.pointerChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.pointerChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.roomAnchorRequested"].topic, method: COMPANION_BRIDGE_EVENTS["companion.roomAnchorRequested"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.summonRequested"].topic, method: COMPANION_BRIDGE_EVENTS["companion.summonRequested"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.layoutCommand"].topic, method: COMPANION_BRIDGE_EVENTS["companion.layoutCommand"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.preferencesChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.preferencesChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.powerPaused"].topic, method: COMPANION_BRIDGE_EVENTS["companion.powerPaused"].subscribeMethod },
  { topic: CONNECTIONS_BRIDGE_EVENTS["connections.socketMessage"].topic, method: CONNECTIONS_BRIDGE_EVENTS["connections.socketMessage"].subscribeMethod },
  { topic: CONNECTIONS_BRIDGE_EVENTS["connections.socketClosed"].topic, method: CONNECTIONS_BRIDGE_EVENTS["connections.socketClosed"].subscribeMethod },
];

const COMPANION_CHAT_TOPICS: ReadonlyArray<{ readonly topic: string; readonly method: string }> = [
  { topic: COMPANION_BRIDGE_EVENTS["companion.stateChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.stateChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.chatTargetChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.chatTargetChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.themeChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.themeChanged"].subscribeMethod },
  { topic: COMPANION_BRIDGE_EVENTS["companion.localeChanged"].topic, method: COMPANION_BRIDGE_EVENTS["companion.localeChanged"].subscribeMethod },
  { topic: CONNECTIONS_BRIDGE_EVENTS["connections.socketMessage"].topic, method: CONNECTIONS_BRIDGE_EVENTS["connections.socketMessage"].subscribeMethod },
  { topic: CONNECTIONS_BRIDGE_EVENTS["connections.socketClosed"].topic, method: CONNECTIONS_BRIDGE_EVENTS["connections.socketClosed"].subscribeMethod },
];

function createEventRouter(
  ipc: PreloadIpcClient,
  mappings: ReadonlyArray<{ readonly topic: string; readonly method: string }>,
): Readonly<Record<string, (listener: (payload: unknown) => void) => () => void>> {
  const listenersByTopic = new Map<string, Set<(payload: unknown) => void>>();
  const onObject: Record<string, (listener: (payload: unknown) => void) => () => void> = {};

  for (const entry of mappings) {
    const bucket = new Set<(payload: unknown) => void>();
    listenersByTopic.set(entry.topic, bucket);
    onObject[entry.method] = (listener: (payload: unknown) => void) => {
      if (typeof listener !== "function") {
        throw new TypeError("listener must be a function");
      }
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
      };
    };
  }

  ipc.on(BRIDGE_EVENT_CHANNEL, (_event, envelope) => {
    if (typeof envelope !== "object" || envelope === null) return;
    const { topic, payload } = envelope as { topic?: unknown; payload?: unknown };
    if (typeof topic !== "string") return;
    const bucket = listenersByTopic.get(topic);
    if (!bucket || bucket.size === 0) return;
    for (const listener of [...bucket]) {
      try {
        listener(payload);
      } catch {
        // 개별 구독자 오류가 다른 구독자에게 번지지 않게 격리한다.
      }
    }
  });

  return Object.freeze(onObject);
}

export function createScreenPreloadApi(ipc: PreloadIpcClient): DesktopPreloadApi {
  const rawBootstrap = ipc.sendSync(BRIDGE_BOOTSTRAP_CHANNEL);
  const bootstrap = deepFreeze(rawBootstrap);

  // 떼어낸 브라우저 창 문서에는 자기 창·자기 표면의 축소된 표면만 노출한다(연결·저장소·attach/detach 차단).
  if (isDetachedWindowBootstrap(bootstrap)) {
    const chromeObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(CHROME_BRIDGE_ACTIONS)) {
      if (!spec.detachedAllowed) continue;
      const fixedActionName = spec.name;
      chromeObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }

    const pagesObj: Record<string, (args?: unknown) => Promise<unknown>> = {
      setBounds: (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, PAGES_BRIDGE_ACTIONS.setBounds.name, args),
    };
    const popupsObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(POPUPS_BRIDGE_ACTIONS)) {
      if (!spec.detachedAllowed) continue;
      const fixedActionName = spec.name;
      popupsObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }
    const windowObj = Object.freeze({
      minimize: () => ipc.invoke(BRIDGE_CALL_CHANNEL, "shell.windowMinimize", {}),
      toggleMaximize: () => ipc.invoke(BRIDGE_CALL_CHANNEL, "shell.windowToggleMaximize", {}),
      close: () => ipc.invoke(BRIDGE_CALL_CHANNEL, "shell.windowClose", {}),
    });

    const detachedApi = {
      bootstrap,
      chrome: Object.freeze(chromeObj),
      pages: Object.freeze(pagesObj),
      popups: Object.freeze(popupsObj),
      window: windowObj,
      on: createEventRouter(ipc, DETACHED_WINDOW_TOPICS),
    };
    return Object.freeze(detachedApi) as unknown as DesktopPreloadApi;
  }

  // 컴패니언 오버레이 문서(`companion-overlay.html`)에는 오버레이 허용 companion 동작·구독과
  // 이벤트 소켓 수신 전용(`socketOpen`/`socketAck`/`socketClose`)만 노출한다.
  if (isCompanionOverlayBootstrap(bootstrap)) {
    const companionObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(COMPANION_BRIDGE_ACTIONS)) {
      if (!spec.allowedRoles?.includes("companion-overlay")) continue;
      const fixedActionName = spec.name;
      companionObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }
    const connectionsObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(CONNECTIONS_BRIDGE_ACTIONS)) {
      if (!spec.allowedRoles?.includes("companion-overlay")) continue;
      const fixedActionName = spec.name;
      connectionsObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }
    const overlayApi = {
      bootstrap,
      companion: Object.freeze(companionObj),
      connections: Object.freeze(connectionsObj),
      on: createEventRouter(ipc, COMPANION_OVERLAY_TOPICS),
    };
    return Object.freeze(overlayApi) as unknown as DesktopPreloadApi;
  }

  // 컴패니언 대화 창 문서(`companion-chat.html`)에는 대화 창 허용 companion 동작·구독과
  // 이벤트 수신과 검증된 협업 신호 송신만 노출한다.
  if (isCompanionChatBootstrap(bootstrap)) {
    const companionObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(COMPANION_BRIDGE_ACTIONS)) {
      if (!spec.allowedRoles?.includes("companion-chat")) continue;
      const fixedActionName = spec.name;
      companionObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }
    const connectionsObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(CONNECTIONS_BRIDGE_ACTIONS)) {
      if (!spec.allowedRoles?.includes("companion-chat")) continue;
      const fixedActionName = spec.name;
      connectionsObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }
    const chatApi = {
      bootstrap,
      companion: Object.freeze(companionObj),
      connections: Object.freeze(connectionsObj),
      on: createEventRouter(ipc, COMPANION_CHAT_TOPICS),
    };
    return Object.freeze(chatApi) as unknown as DesktopPreloadApi;
  }

  // 도메인별 고정 동작 함수 묶음 조립. 메인 문서에 허용된 등록 동작만 노출한다.
  const exposed: Record<string, unknown> = { bootstrap: bootstrap as DesktopBootstrapData };
  for (const [domainName, catalog] of Object.entries(DESKTOP_BRIDGE_DOMAINS)) {
    const domainObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(catalog)) {
      if (spec.allowedRoles && !spec.allowedRoles.includes("main")) continue;
      const fixedActionName = spec.name;
      domainObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }
    exposed[domainName] = Object.freeze(domainObj);
  }

  // 고정 주제별 구독 함수 묶음 조립. 메인 문서에 허용된 주제만 분배한다.
  const eventMappings = (Object.keys(DESKTOP_BRIDGE_EVENTS) as DesktopBridgeEventTopic[])
    .filter((topic) => {
      const audience = DESKTOP_BRIDGE_EVENTS[topic].audience;
      if (audience === undefined || audience === "main" || audience === "both") return true;
      return Array.isArray(audience) && audience.includes("main");
    })
    .map((topic) => ({
      topic: DESKTOP_BRIDGE_EVENTS[topic].topic,
      method: DESKTOP_BRIDGE_EVENTS[topic].subscribeMethod,
    }));
  exposed.on = createEventRouter(ipc, eventMappings);
  return Object.freeze(exposed) as unknown as DesktopPreloadApi;
}
