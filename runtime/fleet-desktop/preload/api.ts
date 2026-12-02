/**
 * 샌드박스 preload 브리지 API 조립기.
 *
 * `contextBridge.exposeInMainWorld("fleetDesktop", api)`로 노출할 객체만 만든다.
 * - 도메인 1단 묶음(`bootstrap`, `shell.*`, `on.*`)으로 고정 동작·구독 함수만 낸다.
 * - `ipcRenderer`, 범용 `invoke(name, ...)`, 범용 `send(name, ...)`, 범용 `on(name, ...)`은
 *   절대 노출하지 않는다.
 * - Node 빌트인·DOM을 가져오지 않아 Electron 없이 단위 테스트로 검증할 수 있다.
 */

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  DESKTOP_BRIDGE_DOMAINS,
  DESKTOP_BRIDGE_EVENTS,
  type DesktopBootstrapData,
  type DesktopBridgeEventTopic,
  type DesktopPreloadApi,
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

export function createScreenPreloadApi(ipc: PreloadIpcClient): DesktopPreloadApi {
  const rawBootstrap = ipc.sendSync(BRIDGE_BOOTSTRAP_CHANNEL) as DesktopBootstrapData;
  const bootstrap = deepFreeze(rawBootstrap);

  // 도메인별 고정 동작 함수 묶음 조립. 등록된 동작 목록 외의 이름은 호출할 수 없다.
  const exposed: Record<string, unknown> = { bootstrap };
  for (const [domainName, catalog] of Object.entries(DESKTOP_BRIDGE_DOMAINS)) {
    const domainObj: Record<string, (args?: unknown) => Promise<unknown>> = {};
    for (const [methodName, spec] of Object.entries(catalog)) {
      const fixedActionName = spec.name;
      domainObj[methodName] = (args?: unknown) => ipc.invoke(BRIDGE_CALL_CHANNEL, fixedActionName, args);
    }
    exposed[domainName] = Object.freeze(domainObj);
  }

  // 고정 주제별 구독 함수 묶음 조립. 단일 내부 리스너가 알려진 주제로만 분배한다.
  const listenersByTopic = new Map<string, Set<(payload: unknown) => void>>();
  const onObject: Record<string, (listener: (payload: unknown) => void) => () => void> = {};

  for (const topic of Object.keys(DESKTOP_BRIDGE_EVENTS) as DesktopBridgeEventTopic[]) {
    const spec = DESKTOP_BRIDGE_EVENTS[topic];
    const bucket = new Set<(payload: unknown) => void>();
    listenersByTopic.set(spec.topic, bucket);
    onObject[spec.subscribeMethod] = (listener: (payload: unknown) => void) => {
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

  exposed.on = Object.freeze(onObject);
  return Object.freeze(exposed) as unknown as DesktopPreloadApi;
}
