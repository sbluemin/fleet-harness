import { createRequire } from "node:module";

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  DESKTOP_BRIDGE_ACTIONS_BY_NAME,
  DESKTOP_BRIDGE_EVENTS,
  bridgeRejectionError,
  type BridgeActionSpec,
  type BridgeRateBudget,
  type DesktopBootstrapData,
  type DesktopBridgeEventPayload,
  type DesktopBridgeEventTopic,
  type DesktopBridgeHandlers,
} from "../bridge/index.js";
import { DESKTOP_APP_ORIGIN, isDesktopAppOrigin } from "./app-scheme.js";

/**
 * Desktop 화면 문서 브리지 메인 분배기 (`src/screen-bridge.ts`).
 *
 * - `ipcMain`은 이 파일에서만 다룬다.
 * - 매 호출마다 다섯 단계를 순서대로 검사한다:
 *   1. 보낸 프레임이 메인이 등록한 자기 문서 `webContents`의 `mainFrame`인가(경로 집합이 아닌 프레임 식별 + 용도 판정)
 *   2. 그 프레임의 출처가 정확히 `fleet-desktop://app`인가
 *   3. 동작 이름이 등록부(`actions`)에 있고, `detached` 역할 문서라면 `detachedAllowed`가 true인가
 *   4. 인자가 그 동작의 검증 함수(`validate`)를 통과하는가(실패 시 인자 값은 절대 로그에 남기지 않는다)
 *   5. 동작별 토큰 버킷 예산(`capacity`, `refillPerSecond`) 안인가
 * - `bridge/chrome.ts`를 포함한 모든 도메인 동작 표(`BridgeActionSpec`)를 어댑터 없이 그대로 받는다.
 */

export type ScreenBridgeRole = "main" | "detached";

export interface BridgeSenderFrame {
  readonly url: string;
  readonly origin?: string;
  send(channel: string, ...args: unknown[]): void;
}

export interface BridgeWebContents {
  readonly mainFrame: BridgeSenderFrame | null;
  isDestroyed(): boolean;
}

export interface BridgeIpcMainEvent {
  readonly sender: BridgeWebContents;
  readonly senderFrame: BridgeSenderFrame | null;
  returnValue: unknown;
}

export interface BridgeIpcMainInvokeEvent {
  readonly sender: BridgeWebContents;
  readonly senderFrame: BridgeSenderFrame | null;
}

export interface BridgeIpcMainLike {
  on(channel: string, listener: (event: BridgeIpcMainEvent) => void): unknown;
  removeListener(channel: string, listener: (event: BridgeIpcMainEvent) => void): unknown;
  handle(
    channel: string,
    listener: (event: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>,
  ): void;
  removeHandler(channel: string): void;
}

export type BridgeActionHandlerMap = Readonly<Record<string, (args: unknown) => unknown | Promise<unknown>>>;

export interface ScreenBridgeAttachOptions {
  readonly role?: ScreenBridgeRole;
}

export interface ScreenBridgeDispatcherDeps {
  readonly ipcMain?: BridgeIpcMainLike;
  readonly actions: ReadonlyMap<string, BridgeActionSpec>;
  readonly handlers: BridgeActionHandlerMap;
  readonly allowedTopics: ReadonlySet<string>;
  readonly getBootstrap: (role: ScreenBridgeRole) => unknown;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface ScreenBridgeDispatcher {
  /** 메인이 만든 화면 문서 또는 분리 창 문서 `webContents`를 용도와 함께 등록한다. */
  attach(contents: BridgeWebContents, options?: ScreenBridgeAttachOptions): () => void;
  /** 등록된 자기 문서의 `mainFrame`으로만 푸시 주제를 전송한다. */
  emit(topic: string, payload: unknown): void;
  dispose(): void;
}

export interface ScreenBridgeDeps {
  readonly ipcMain?: BridgeIpcMainLike;
  readonly getBootstrap: (role: ScreenBridgeRole) => DesktopBootstrapData;
  readonly handlers: DesktopBridgeHandlers;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface ScreenBridge {
  attach(contents: BridgeWebContents, options?: ScreenBridgeAttachOptions): () => void;
  emit<T extends DesktopBridgeEventTopic>(topic: T, payload: DesktopBridgeEventPayload<T>): void;
  dispose(): void;
}

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

/** 등록된 동작 표와 메인 처리기 표가 정확히 1:1인지 기동 시점에 검증한다. */
function assertHandlerParity(
  actions: ReadonlyMap<string, BridgeActionSpec>,
  handlers: BridgeActionHandlerMap,
): void {
  const handlerKeys = new Set(Object.keys(handlers));
  for (const actionName of actions.keys()) {
    if (!handlerKeys.has(actionName) || typeof handlers[actionName] !== "function") {
      throw new Error(`screen_bridge_missing_handler:${actionName}`);
    }
    handlerKeys.delete(actionName);
  }
  if (handlerKeys.size > 0) {
    throw new Error(`screen_bridge_unlisted_handler:${[...handlerKeys].sort().join(",")}`);
  }
}

function resolveElectronIpcMain(): BridgeIpcMainLike {
  const req = createRequire(import.meta.url);
  const electronModule = req("electron") as { readonly ipcMain?: BridgeIpcMainLike };
  if (!electronModule.ipcMain) {
    throw new Error("screen_bridge_ipc_main_unavailable");
  }
  return electronModule.ipcMain;
}

export function createScreenBridgeDispatcher(deps: ScreenBridgeDispatcherDeps): ScreenBridgeDispatcher {
  assertHandlerParity(deps.actions, deps.handlers);

  const ipc = deps.ipcMain ?? resolveElectronIpcMain();
  const now = deps.now ?? (() => Date.now());
  const attached = new Map<BridgeWebContents, ScreenBridgeRole>();
  const bucketsBySender = new WeakMap<BridgeWebContents, Map<string, TokenBucketState>>();
  let disposed = false;

  const authorizeSender = (
    sender: BridgeWebContents,
    senderFrame: BridgeSenderFrame | null,
  ): { readonly ok: true; readonly role: ScreenBridgeRole } | { readonly ok: false; readonly detail: string } => {
    const role = attached.get(sender);
    if (!role || sender.isDestroyed()) {
      return { ok: false, detail: "unregistered_contents" };
    }
    if (!senderFrame || !sender.mainFrame || senderFrame !== sender.mainFrame) {
      return { ok: false, detail: "not_main_frame" };
    }
    if (typeof senderFrame.url !== "string" || !isDesktopAppOrigin(senderFrame.url)) {
      return { ok: false, detail: "origin" };
    }
    if (
      typeof senderFrame.origin === "string"
      && senderFrame.origin.length > 0
      && senderFrame.origin !== DESKTOP_APP_ORIGIN
    ) {
      return { ok: false, detail: "frame_origin" };
    }
    return { ok: true, role };
  };

  const consumeBudget = (
    sender: BridgeWebContents,
    actionName: string,
    budget: BridgeRateBudget,
  ): boolean => {
    let senderBuckets = bucketsBySender.get(sender);
    if (!senderBuckets) {
      senderBuckets = new Map();
      bucketsBySender.set(sender, senderBuckets);
    }
    const currentMs = now();
    let state = senderBuckets.get(actionName);
    if (!state) {
      state = { tokens: budget.capacity, lastRefillMs: currentMs };
      senderBuckets.set(actionName, state);
    } else {
      const elapsedSec = Math.max(0, (currentMs - state.lastRefillMs) / 1000);
      state.tokens = Math.min(budget.capacity, state.tokens + elapsedSec * budget.refillPerSecond);
      state.lastRefillMs = currentMs;
    }
    if (state.tokens < 1) {
      return false;
    }
    state.tokens -= 1;
    return true;
  };

  const onBootstrap = (event: BridgeIpcMainEvent): void => {
    const auth = authorizeSender(event.sender, event.senderFrame);
    if (!auth.ok) {
      deps.log?.(`bridge bootstrap rejected: unauthorized_frame (${auth.detail})`);
      event.returnValue = null;
      return;
    }
    event.returnValue = deps.getBootstrap(auth.role);
  };

  const onCall = async (
    event: BridgeIpcMainInvokeEvent,
    rawAction: unknown,
    rawArgs: unknown,
  ): Promise<unknown> => {
    // 1·2단계: 등록된 자기 문서 mainFrame 식별 + 정확히 fleet-desktop://app 출처
    const auth = authorizeSender(event.sender, event.senderFrame);
    if (!auth.ok) {
      deps.log?.(`bridge rejected: unauthorized_frame (${auth.detail})`);
      throw bridgeRejectionError("unauthorized_frame");
    }

    // 3단계: 고정 동작 목록 + 용도별(main vs detached) 허용 여부
    if (typeof rawAction !== "string") {
      deps.log?.("bridge rejected: unknown_action");
      throw bridgeRejectionError("unknown_action");
    }
    const spec = deps.actions.get(rawAction);
    if (!spec) {
      deps.log?.("bridge rejected: unknown_action");
      throw bridgeRejectionError("unknown_action");
    }
    if (auth.role === "detached" && !spec.detachedAllowed) {
      deps.log?.(`bridge rejected: unauthorized_frame (detached_disallowed action=${spec.name})`);
      throw bridgeRejectionError("unauthorized_frame");
    }

    // 4단계: 인자 검증 (인자 값은 절대 로그에 남기지 않는다)
    const validatedArgs = spec.validate(rawArgs);
    if (validatedArgs === null) {
      deps.log?.(`bridge rejected: invalid_args action=${spec.name}`);
      throw bridgeRejectionError("invalid_args");
    }

    // 5단계: 동작별 토큰 버킷 예산 검사
    if (!consumeBudget(event.sender, spec.name, spec.budget)) {
      deps.log?.(`bridge rejected: rate_limited action=${spec.name}`);
      throw bridgeRejectionError("rate_limited");
    }

    const handler = deps.handlers[spec.name]!;
    return handler(validatedArgs);
  };

  ipc.on(BRIDGE_BOOTSTRAP_CHANNEL, onBootstrap);
  ipc.handle(BRIDGE_CALL_CHANNEL, onCall);

  return {
    attach(contents, options = {}): () => void {
      if (disposed) return () => {};
      const role: ScreenBridgeRole = options.role ?? "main";
      attached.set(contents, role);
      return () => {
        attached.delete(contents);
        bucketsBySender.delete(contents);
      };
    },

    emit(topic: string, payload: unknown): void {
      if (disposed || !deps.allowedTopics.has(topic)) return;
      for (const target of [...attached.keys()]) {
        if (target.isDestroyed()) {
          attached.delete(target);
          bucketsBySender.delete(target);
          continue;
        }
        const frame = target.mainFrame;
        if (!frame || !isDesktopAppOrigin(frame.url)) continue;
        try {
          frame.send(BRIDGE_EVENT_CHANNEL, { topic, payload });
        } catch {
          // 프레임이 닫히는 중이면 무시한다.
        }
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      attached.clear();
      ipc.removeListener(BRIDGE_BOOTSTRAP_CHANNEL, onBootstrap);
      ipc.removeHandler(BRIDGE_CALL_CHANNEL);
    },
  };
}

export function createScreenBridge(deps: ScreenBridgeDeps): ScreenBridge {
  const dispatcher = createScreenBridgeDispatcher({
    ipcMain: deps.ipcMain,
    actions: DESKTOP_BRIDGE_ACTIONS_BY_NAME,
    handlers: deps.handlers as unknown as BridgeActionHandlerMap,
    allowedTopics: new Set<string>(Object.keys(DESKTOP_BRIDGE_EVENTS)),
    getBootstrap: deps.getBootstrap,
    now: deps.now,
    log: deps.log,
  });

  return {
    attach: dispatcher.attach,
    emit<T extends DesktopBridgeEventTopic>(topic: T, payload: DesktopBridgeEventPayload<T>): void {
      dispatcher.emit(topic, payload);
    },
    dispose: dispatcher.dispose,
  };
}
