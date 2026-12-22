import { createRequire } from "node:module";

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  DESKTOP_BRIDGE_ACTIONS_BY_NAME,
  DESKTOP_BRIDGE_EVENTS,
  bridgeRejectionError,
  type AnyDesktopBootstrapData,
  type BridgeActionSpec,
  type BridgeDocumentRole,
  type BridgeEventAudience,
  type BridgeRateBudget,
  type DesktopBridgeEventPayload,
  type DesktopBridgeEventTopic,
  type DesktopBridgeHandlers,
} from "../bridge/index.js";
import { DESKTOP_APP_ORIGIN, isAllowedDesktopDocumentUrl, isDesktopAppOrigin } from "./app-scheme.js";

/**
 * Desktop 화면 문서 브리지 메인 분배기 (`src/screen-bridge.ts`).
 *
 * - `ipcMain`은 이 파일에서만 다룬다.
 * - 매 호출마다 다섯 단계를 순서대로 검사한다:
 *   1. 보낸 프레임이 메인이 등록한 자기 문서 `webContents`의 `mainFrame`인가(경로 집합이 아닌 프레임 식별 + 용도 판정)
 *   2. 그 프레임의 출처가 정확히 `fleet-desktop://app`인가
 *   3. 문서별 전체 호출 예산(미등록 동작·잘못된 인자 폭주 차단)과 고정 동작 목록·용도(`detachedAllowed`) 검사
 *   4. 동작별 토큰 버킷 예산(`capacity`, `refillPerSecond`) — 인자 검증보다 먼저 차감해 잘못된 인자 폭주로 예산을 비켜 가지 못하게 한다
 *   5. 인자가 그 동작의 검증 함수(`validate`)를 통과하는가(실패 시 인자 값은 절대 로그에 남기지 않는다)
 * - 모든 처리기에는 메인이 등록한 `webContents`에서 파생한 호출자 문맥 `(args, caller)`을 넘긴다.
 *   문서가 준 값으로 문맥을 만들지 않는다.
 * - `emit`은 주제별 수신 용도(`audience`)와 창(`windowScoped`)·표면(`surfaceScoped`) 범위를 검사해
 *   떼어낸 창 문서가 자기 표면·자기 창 이외의 주제(연결·저장소·다른 표면)를 절대 받지 못하게 한다.
 */

export type ScreenBridgeRole = BridgeDocumentRole;

export interface ScreenBridgeSurfaceRef {
  readonly connectionId: string;
  readonly surfaceId: string;
}

export interface BridgeSenderFrame {
  readonly url: string;
  readonly origin?: string;
  send(channel: string, ...args: unknown[]): void;
}

export interface BridgeWebContents {
  readonly mainFrame: BridgeSenderFrame | null;
  isDestroyed(): boolean;
}

/**
 * 메인이 등록한 `webContents`에서만 얻는 호출자 문맥.
 * 문서 인자에서 읽지 않으며, `src/browser-chrome-bridge/`처럼 창·표면 단위로 권한을 검사하는 처리기에 그대로 넘긴다.
 */
export interface ScreenBridgeCaller {
  readonly sender: BridgeWebContents;
  readonly role: ScreenBridgeRole;
  readonly windowId: string;
  readonly surface: ScreenBridgeSurfaceRef | null;
}

export type ResolvedChromeBridgeCaller =
  | { readonly kind: "screen"; readonly windowId: string }
  | { readonly kind: "detached-window"; readonly windowId: string; readonly surface: ScreenBridgeSurfaceRef };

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

export type BridgeActionHandlerMap = Readonly<
  Record<string, (args: unknown, caller: ScreenBridgeCaller) => unknown | Promise<unknown>>
>;

export interface ScreenBridgeAttachOptions {
  readonly role?: ScreenBridgeRole;
  /** 메인이 부여한 창 식별자. 생략하면 등록 시점의 고유 불투명 id를 부여한다. */
  readonly windowId?: string;
  /** 떼어낸 브라우저 창 문서가 영구적으로 묶이는 표면(메인이 등록). */
  readonly surface?: ScreenBridgeSurfaceRef;
}

export interface BridgeTopicPolicy {
  /** 이 주제를 받을 수 있는 문서 용도. 미지정 주제는 기본 `"main"`(떼어낸 창에 나가지 않음). */
  readonly audience: BridgeEventAudience;
  /** true이면 떼어낸 창 문서는 `target.surface`(또는 `payload.surface`)가 자기 표면과 같을 때만 받는다. */
  readonly surfaceScoped?: boolean;
  /** true이면 떼어낸 창 문서는 `target.windowId`가 자기 창 id와 같을 때만 받는다. */
  readonly windowScoped?: boolean;
}

export interface ScreenBridgeEmitTarget {
  /** 지정하면 해당 `webContents` 하나에만 보낸다(소켓 프레임·닫힘 등). */
  readonly sender?: BridgeWebContents;
  /** 지정하면 해당 `windowId`의 문서에만 보낸다. */
  readonly windowId?: string;
  /** 표면 범위 주제의 대상 표면. 생략하면 `payload.surface`에서 읽는다. */
  readonly surface?: ScreenBridgeSurfaceRef;
}

export interface ScreenBridgeDispatcherDeps {
  readonly ipcMain?: BridgeIpcMainLike;
  readonly actions: ReadonlyMap<string, BridgeActionSpec>;
  readonly handlers: BridgeActionHandlerMap;
  readonly allowedTopics: ReadonlySet<string>;
  /** 주제별 수신 용도·범위 정책. 없는 주제는 `"main"` 전용으로 잠근다. */
  readonly topicPolicies?: ReadonlyMap<string, BridgeTopicPolicy>;
  /** 문서별 전체 IPC 호출 예산(잘못된 인자·미등록 동작 폭주 방어). */
  readonly senderBudget?: BridgeRateBudget;
  readonly getBootstrap: (role: ScreenBridgeRole, caller: ScreenBridgeCaller) => unknown;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface ScreenBridgeDispatcher {
  /** 메인이 만든 화면 문서 또는 분리 창 문서 `webContents`를 용도·창 id·표면과 함께 등록한다. */
  attach(contents: BridgeWebContents, options?: ScreenBridgeAttachOptions): () => void;
  /** 주제 정책·창·표면 범위를 만족하는 등록 문서의 `mainFrame`으로만 푸시 주제를 전송한다. */
  emit(topic: string, payload: unknown, target?: ScreenBridgeEmitTarget): void;
  /**
   * 앱 종료 중 IPC 처리기 선해제로 인한 `No handler registered` 오류 폭주를 막기 위해
   * 새 푸시와 실제 처리기 실행만 멈추고, 이미 등록돼 있던 창들의 종료 직전 호출은 조용히 흘린다.
   * 실제 `ipcMain.removeHandler`는 모든 창이 닫힌 뒤 `dispose()`에서 수행한다.
   */
  beginShutdown(): void;
  dispose(): void;
}

export interface ScreenBridgeDeps {
  readonly ipcMain?: BridgeIpcMainLike;
  readonly getBootstrap: (
    role: ScreenBridgeRole,
    caller: ScreenBridgeCaller,
  ) => AnyDesktopBootstrapData;
  readonly handlers: DesktopBridgeHandlers;
  /** `bridge/chrome.ts` 등 추가 도메인 동작을 한 분배기에 합칠 때 넘긴다. */
  readonly extraActions?: ReadonlyMap<string, BridgeActionSpec>;
  readonly extraHandlers?: BridgeActionHandlerMap;
  readonly extraTopicPolicies?: ReadonlyMap<string, BridgeTopicPolicy>;
  readonly senderBudget?: BridgeRateBudget;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface ScreenBridge {
  attach(contents: BridgeWebContents, options?: ScreenBridgeAttachOptions): () => void;
  emit<T extends DesktopBridgeEventTopic>(
    topic: T,
    payload: DesktopBridgeEventPayload<T>,
    target?: ScreenBridgeEmitTarget,
  ): void;
  /** 추가 등록된 주제(`chrome.snapshot` 등)를 정책 검사 아래 전송한다. */
  emitTopic(topic: string, payload: unknown, target?: ScreenBridgeEmitTarget): void;
  beginShutdown?(): void;
  dispose(): void;
}

interface AttachedDocument {
  readonly role: ScreenBridgeRole;
  readonly windowId: string;
  readonly surface: ScreenBridgeSurfaceRef | null;
}

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

const DEFAULT_SENDER_BUDGET: BridgeRateBudget = {
  capacity: 1_200,
  refillPerSecond: 600,
};

const SENDER_TOTAL_BUCKET_KEY = "\0sender_total";

/** `src/browser-chrome-bridge/`의 `ChromeBridgeCaller`로 변환한다. 떼어낸 창에 표면이 없으면 null. */
export function toChromeBridgeCaller(caller: ScreenBridgeCaller): ResolvedChromeBridgeCaller | null {
  if (caller.role === "main") {
    return { kind: "screen", windowId: caller.windowId };
  }
  if (!caller.surface) {
    return null;
  }
  return {
    kind: "detached-window",
    windowId: caller.windowId,
    surface: caller.surface,
  };
}

/**
 * `createChromeBridgeHandlers(...).byActionName`을 단일 `createScreenBridgeDispatcher`에
 * 어댑터 없이 꽂기 위한 얇은 연결기. 떼어낸 창마다 분배기를 따로 만들지 않고,
 * 메인이 등록한 `webContents`의 문맥으로 표면을 판정한다.
 */
export function bindChromeBridgeHandlersToDispatcher(
  byActionName: Readonly<
    Record<string, (args: unknown, caller: ResolvedChromeBridgeCaller) => unknown | Promise<unknown>>
  >,
): BridgeActionHandlerMap {
  const bound: Record<string, (args: unknown, caller: ScreenBridgeCaller) => unknown | Promise<unknown>> = {};
  for (const [actionName, handler] of Object.entries(byActionName)) {
    bound[actionName] = (args, caller) => {
      const chromeCaller = toChromeBridgeCaller(caller);
      if (!chromeCaller) {
        throw bridgeRejectionError("unauthorized_frame");
      }
      return handler(args, chromeCaller);
    };
  }
  return bound;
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

function extractSurfaceRef(payload: unknown): ScreenBridgeSurfaceRef | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const candidate = (payload as { readonly surface?: unknown }).surface;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) return null;
  const { connectionId, surfaceId } = candidate as { readonly connectionId?: unknown; readonly surfaceId?: unknown };
  if (typeof connectionId !== "string" || typeof surfaceId !== "string") return null;
  if (connectionId.length === 0 || surfaceId.length === 0) return null;
  return { connectionId, surfaceId };
}

function sameSurface(a: ScreenBridgeSurfaceRef | null, b: ScreenBridgeSurfaceRef | null): boolean {
  return a !== null && b !== null && a.connectionId === b.connectionId && a.surfaceId === b.surfaceId;
}

function isAudienceAllowedForRole(audience: BridgeEventAudience, role: ScreenBridgeRole): boolean {
  if (Array.isArray(audience)) {
    return audience.includes(role);
  }
  if (audience === "both") {
    return role === "main" || role === "detached";
  }
  return audience === role;
}

export function buildTopicPoliciesFromCatalog(
  events: Readonly<
    Record<
      string,
      {
        readonly topic: string;
        readonly audience?: BridgeEventAudience;
        readonly windowScoped?: boolean;
        readonly surfaceScoped?: boolean;
      }
    >
  >,
): Map<string, BridgeTopicPolicy> {
  const policies = new Map<string, BridgeTopicPolicy>();
  for (const spec of Object.values(events)) {
    policies.set(spec.topic, {
      audience: spec.audience ?? "main",
      ...(spec.windowScoped ? { windowScoped: true } : {}),
      ...(spec.surfaceScoped ? { surfaceScoped: true } : {}),
    });
  }
  return policies;
}

export function createScreenBridgeDispatcher(deps: ScreenBridgeDispatcherDeps): ScreenBridgeDispatcher {
  assertHandlerParity(deps.actions, deps.handlers);

  const ipc = deps.ipcMain ?? resolveElectronIpcMain();
  const now = deps.now ?? (() => Date.now());
  const senderBudget = deps.senderBudget ?? DEFAULT_SENDER_BUDGET;
  const attached = new Map<BridgeWebContents, AttachedDocument>();
  const knownSenders = new WeakSet<BridgeWebContents>();
  const bucketsBySender = new WeakMap<BridgeWebContents, Map<string, TokenBucketState>>();
  let nextWindowSeq = 0;
  let shuttingDown = false;
  let disposed = false;

  const authorizeSender = (
    sender: BridgeWebContents,
    senderFrame: BridgeSenderFrame | null,
  ): { readonly ok: true; readonly caller: ScreenBridgeCaller } | { readonly ok: false; readonly detail: string } => {
    const registration = attached.get(sender);
    if (!registration || sender.isDestroyed()) {
      return { ok: false, detail: "unregistered_contents" };
    }
    if (!senderFrame || !sender.mainFrame || senderFrame !== sender.mainFrame) {
      return { ok: false, detail: "not_main_frame" };
    }
    if (typeof senderFrame.url !== "string" || !isDesktopAppOrigin(senderFrame.url)) {
      return { ok: false, detail: "origin" };
    }
    if (!isAllowedDesktopDocumentUrl(senderFrame.url, registration.role)) {
      return { ok: false, detail: "document_path" };
    }
    if (
      typeof senderFrame.origin === "string"
      && senderFrame.origin.length > 0
      && senderFrame.origin !== DESKTOP_APP_ORIGIN
    ) {
      return { ok: false, detail: "frame_origin" };
    }
    return {
      ok: true,
      caller: {
        sender,
        role: registration.role,
        windowId: registration.windowId,
        surface: registration.surface,
      },
    };
  };

  const consumeBudget = (
    sender: BridgeWebContents,
    bucketKey: string,
    budget: BridgeRateBudget,
  ): boolean => {
    let senderBuckets = bucketsBySender.get(sender);
    if (!senderBuckets) {
      senderBuckets = new Map();
      bucketsBySender.set(sender, senderBuckets);
    }
    const currentMs = now();
    let state = senderBuckets.get(bucketKey);
    if (!state) {
      state = { tokens: budget.capacity, lastRefillMs: currentMs };
      senderBuckets.set(bucketKey, state);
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
    if (shuttingDown || disposed) {
      event.returnValue = null;
      return;
    }
    const auth = authorizeSender(event.sender, event.senderFrame);
    if (!auth.ok) {
      deps.log?.(`bridge bootstrap rejected: unauthorized_frame (${auth.detail})`);
      event.returnValue = null;
      return;
    }
    event.returnValue = deps.getBootstrap(auth.caller.role, auth.caller);
  };

  const onCall = async (
    event: BridgeIpcMainInvokeEvent,
    rawAction: unknown,
    rawArgs: unknown,
  ): Promise<unknown> => {
    if (shuttingDown || disposed) {
      if (knownSenders.has(event.sender)) {
        return { ok: false, shuttingDown: true };
      }
      throw bridgeRejectionError("unauthorized_frame");
    }
    // 1·2단계: 등록된 자기 문서 mainFrame 식별 + 정확히 fleet-desktop://app 출처
    const auth = authorizeSender(event.sender, event.senderFrame);
    if (!auth.ok) {
      deps.log?.(`bridge rejected: unauthorized_frame (${auth.detail})`);
      throw bridgeRejectionError("unauthorized_frame");
    }

    // 문서별 전체 호출 예산: 미등록 동작·용도 위반·잘못된 인자 폭주도 예산을 소모한다.
    if (!consumeBudget(event.sender, SENDER_TOTAL_BUCKET_KEY, senderBudget)) {
      deps.log?.("bridge rejected: rate_limited (sender_total)");
      throw bridgeRejectionError("rate_limited");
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
    const roleAllowed = spec.allowedRoles
      ? spec.allowedRoles.includes(auth.caller.role)
      : (auth.caller.role === "main" || (auth.caller.role === "detached" && spec.detachedAllowed));
    if (!roleAllowed) {
      deps.log?.(`bridge rejected: unauthorized_frame (role_disallowed role=${auth.caller.role} action=${spec.name})`);
      throw bridgeRejectionError("unauthorized_frame");
    }

    // 4단계: 동작별 토큰 버킷 예산 검사 (인자 검증보다 먼저 차감해 잘못된 인자 폭주를 막는다)
    if (!consumeBudget(event.sender, spec.name, spec.budget)) {
      deps.log?.(`bridge rejected: rate_limited action=${spec.name}`);
      throw bridgeRejectionError("rate_limited");
    }

    // 5단계: 인자 검증 (인자 값은 절대 로그에 남기지 않는다)
    const validatedArgs = spec.validate(rawArgs);
    if (validatedArgs === null) {
      deps.log?.(`bridge rejected: invalid_args action=${spec.name}`);
      throw bridgeRejectionError("invalid_args");
    }

    const handler = deps.handlers[spec.name]!;
    return handler(validatedArgs, auth.caller);
  };

  ipc.on(BRIDGE_BOOTSTRAP_CHANNEL, onBootstrap);
  ipc.handle(BRIDGE_CALL_CHANNEL, onCall);

  return {
    attach(contents, options = {}): () => void {
      if (disposed || shuttingDown) return () => {};
      const role: ScreenBridgeRole = options.role ?? "main";
      const windowId = options.windowId && options.windowId.length > 0
        ? options.windowId
        : `${role}-${++nextWindowSeq}`;
      const surface: ScreenBridgeSurfaceRef | null = options.surface
        ? { connectionId: options.surface.connectionId, surfaceId: options.surface.surfaceId }
        : null;
      attached.set(contents, { role, windowId, surface });
      knownSenders.add(contents);
      return () => {
        attached.delete(contents);
        bucketsBySender.delete(contents);
      };
    },

    emit(topic: string, payload: unknown, target?: ScreenBridgeEmitTarget): void {
      if (disposed || shuttingDown || !deps.allowedTopics.has(topic)) return;
      const policy: BridgeTopicPolicy = deps.topicPolicies?.get(topic) ?? { audience: "main" };
      const eventSurface = target?.surface ?? (policy.surfaceScoped ? extractSurfaceRef(payload) : null);

      for (const [contents, registration] of [...attached.entries()]) {
        if (contents.isDestroyed()) {
          attached.delete(contents);
          bucketsBySender.delete(contents);
          continue;
        }
        if (target?.sender && contents !== target.sender) continue;
        if (target?.windowId !== undefined && registration.windowId !== target.windowId) continue;

        if (!isAudienceAllowedForRole(policy.audience, registration.role)) continue;
        if (registration.role === "detached") {
          // 떼어낸 창 문서는 허용된 주제 가운데 자기 표면·자기 창에 해당하는 알림만 받는다.
          if (policy.surfaceScoped || target?.surface !== undefined) {
            if (!sameSurface(registration.surface, eventSurface)) continue;
          }
          if (policy.windowScoped) {
            if (target?.windowId === undefined || registration.windowId !== target.windowId) continue;
          }
        } else if (registration.role !== "main" && policy.windowScoped) {
          if (target?.windowId === undefined || registration.windowId !== target.windowId) continue;
        }

        try {
          // 화면 프로세스가 죽은 창은 주소를 읽기만 해도 예외를 낸다.
          const frame = contents.mainFrame;
          if (!frame || !isAllowedDesktopDocumentUrl(frame.url, registration.role)) continue;
          frame.send(BRIDGE_EVENT_CHANNEL, { topic, payload });
        } catch {
          // 프레임이 닫히는 중이면 무시한다.
        }
      }
    },

    beginShutdown(): void {
      if (disposed || shuttingDown) return;
      shuttingDown = true;
      attached.clear();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      shuttingDown = true;
      attached.clear();
      ipc.removeListener(BRIDGE_BOOTSTRAP_CHANNEL, onBootstrap);
      ipc.removeHandler(BRIDGE_CALL_CHANNEL);
    },
  };
}

export function createScreenBridge(deps: ScreenBridgeDeps): ScreenBridge {
  const mergedActions = new Map<string, BridgeActionSpec>(DESKTOP_BRIDGE_ACTIONS_BY_NAME);
  if (deps.extraActions) {
    for (const [name, spec] of deps.extraActions) {
      if (mergedActions.has(name)) {
        throw new Error(`bridge_duplicate_action:${name}`);
      }
      mergedActions.set(name, spec);
    }
  }

  const mergedHandlers: Record<string, (args: unknown, caller: ScreenBridgeCaller) => unknown | Promise<unknown>> = {
    ...(deps.handlers as unknown as BridgeActionHandlerMap),
    ...(deps.extraHandlers ?? {}),
  };

  const topicPolicies = buildTopicPoliciesFromCatalog(DESKTOP_BRIDGE_EVENTS);
  const allowedTopics = new Set<string>(Object.keys(DESKTOP_BRIDGE_EVENTS));
  if (deps.extraTopicPolicies) {
    for (const [topic, policy] of deps.extraTopicPolicies) {
      allowedTopics.add(topic);
      topicPolicies.set(topic, policy);
    }
  }

  const dispatcher = createScreenBridgeDispatcher({
    ipcMain: deps.ipcMain,
    actions: mergedActions,
    handlers: mergedHandlers,
    allowedTopics,
    topicPolicies,
    ...(deps.senderBudget ? { senderBudget: deps.senderBudget } : {}),
    getBootstrap: deps.getBootstrap,
    now: deps.now,
    log: deps.log,
  });

  return {
    attach: dispatcher.attach,
    emit<T extends DesktopBridgeEventTopic>(
      topic: T,
      payload: DesktopBridgeEventPayload<T>,
      target?: ScreenBridgeEmitTarget,
    ): void {
      dispatcher.emit(topic, payload, target);
    },
    emitTopic(topic: string, payload: unknown, target?: ScreenBridgeEmitTarget): void {
      dispatcher.emit(topic, payload, target);
    },
    beginShutdown: dispatcher.beginShutdown,
    dispose: dispatcher.dispose,
  };
}
