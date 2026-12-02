/**
 * Fleet Desktop 화면 문서 ↔ 메인 프로세스 단일 브리지 계약 (`bridge/index.ts`).
 *
 * - 전송 채널은 셋뿐이다: `fleet-desktop:bootstrap`(sendSync 1회), `fleet-desktop:call`(invoke),
 *   `fleet-desktop:event`(mainFrame.send).
 * - preload는 도메인 1단 묶음(`window.fleetDesktop.shell.*`, `window.fleetDesktop.on.*`,
 *   `window.fleetDesktop.bootstrap`)으로 고정 함수만 노출한다.
 * - 도메인 동작 표는 `bridge/chrome.ts`와 같은 모양(`{ name, validate, budget: { capacity, refillPerSecond }, detachedAllowed }`)을
 *   공유한다. 처리기가 구현된 도메인만 활성 등록부(`DESKTOP_BRIDGE_DOMAINS`)에 올린다.
 * - Node·DOM·Electron을 가져오지 않는다.
 */

import {
  SHELL_BRIDGE_ACTIONS,
  SHELL_BRIDGE_EVENTS,
  type BridgeActionCatalog,
  type BridgeActionSpec,
  type BridgeInsets,
  type BridgeTitleBarCutouts,
  type BridgeWindowState,
} from "./shell.js";

export * from "./shell.js";

export const BRIDGE_BOOTSTRAP_CHANNEL = "fleet-desktop:bootstrap";
export const BRIDGE_CALL_CHANNEL = "fleet-desktop:call";
export const BRIDGE_EVENT_CHANNEL = "fleet-desktop:event";

/**
 * 메인이 발급하는 불투명 연결 id 규칙의 단일 정의.
 * 기기 저장소 키가 `c:<connectionId>:<key>` 모양이므로 콜론(`:`)을 금지하고,
 * 경로 조각 충돌을 막기 위해 `.`과 `..` 자체도 금지한다.
 * `src/app-scheme.ts`와 `bridge/chrome.ts`가 모두 이 상수를 가져다 쓴다.
 */
export const CONNECTION_ID_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/u;

export function isValidConnectionId(value: unknown): value is string {
  return typeof value === "string" && CONNECTION_ID_PATTERN.test(value);
}

export type BridgeRejectionReason =
  | "unauthorized_frame"
  | "unknown_action"
  | "invalid_args"
  | "rate_limited";

export function bridgeRejectionError(reason: BridgeRejectionReason): Error {
  return new Error(`bridge_rejected:${reason}`);
}

// ─── Bootstrap & Shared DTOs (bridge-needs-screen.md §1) ──────────────────────

export type BridgeConnectionStatus =
  | "connecting"
  | "open"
  | "reconnecting"
  | "unauthorized"
  | "incompatible"
  | "closed";

export interface BridgeApiContractInfo {
  readonly contract: { readonly major: number; readonly minor: number };
  readonly server: { readonly id: string; readonly version: string };
  readonly capabilities: readonly string[];
}

export interface BridgeConnectionRecord {
  /** 메인이 발급한 불투명 연결 id (1..64자, 콜론 금지). 출처·지문·자격 없음. */
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly status: BridgeConnectionStatus;
  readonly contract: BridgeApiContractInfo | null;
  readonly access: "full" | "monitoring" | null;
  readonly closed?: boolean;
  readonly requiresJoin?: boolean;
}

export type BridgeExternalAddResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: string; readonly retryAfterMs?: number };

export interface BridgePageBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BridgePageViewport {
  readonly width: number;
  readonly height: number;
}

export type BridgePagePresentation = "attached" | "detached" | "none";

export interface BridgePagePresentationEntry {
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly presentation: BridgePagePresentation;
}

export type BridgeAppUpdateState =
  | { readonly phase: "idle" }
  | { readonly phase: "available"; readonly version: string }
  | { readonly phase: "downloading"; readonly version: string; readonly progress: number | null }
  | { readonly phase: "ready"; readonly version: string }
  | { readonly phase: "failed"; readonly reason: string };

export interface DesktopBootstrapData {
  readonly schemaVersion: 1;
  readonly platform: "darwin" | "win32" | "linux";
  readonly appVersion: string;
  readonly locale: string;
  readonly storage: {
    readonly entries: Readonly<Record<string, string>>;
    readonly maxBytes: number;
  };
  readonly connections: {
    readonly all: readonly BridgeConnectionRecord[];
    readonly homeId: string | null;
    readonly preferredId: string | null;
  };
  readonly window: {
    readonly state: BridgeWindowState;
    readonly insets: BridgeInsets;
    readonly titleBar: {
      readonly supported: boolean;
      readonly supportsBackdropTransparent: boolean;
      readonly cutouts: BridgeTitleBarCutouts;
    };
  };
  readonly managed: {
    readonly targets: readonly string[];
    readonly canAddManaged: boolean;
    readonly canRequestPermission: boolean;
    readonly canCaptureWindow: boolean;
  };
  readonly pages: {
    readonly viewport: BridgePageViewport | null;
    readonly presentations: readonly BridgePagePresentationEntry[];
  };
  readonly fonts: {
    readonly scale: number;
  };
  readonly updates: {
    readonly enabled: boolean;
    readonly state: BridgeAppUpdateState;
  };
  readonly popupLayer: {
    readonly mode: "same-document" | "child-window";
    readonly layerUrl?: string;
  };
}

// ─── Domain Action Catalogs & Unified Registry ────────────────────────────────

/**
 * 하나 이상의 도메인 동작 표(`SHELL_BRIDGE_ACTIONS`, `CHROME_BRIDGE_ACTIONS` 등)를
 * 와이어 동작 이름(`spec.name`) 기준 단일 등록부로 모은다.
 */
export function createBridgeActionRegistry(
  catalogs: readonly BridgeActionCatalog[],
): ReadonlyMap<string, BridgeActionSpec> {
  const byName = new Map<string, BridgeActionSpec>();
  for (const catalog of catalogs) {
    for (const spec of Object.values(catalog)) {
      if (byName.has(spec.name)) {
        throw new Error(`bridge_duplicate_action:${spec.name}`);
      }
      byName.set(spec.name, spec);
    }
  }
  return byName;
}

/**
 * 현재 메인에 처리기가 연결된 활성 도메인 묶음.
 * `connections`·`pages`·`popups`·`chrome` 처리기가 구현되는 임무에서 각 도메인 표를 여기에 추가한다.
 */
export const DESKTOP_BRIDGE_DOMAINS = {
  shell: SHELL_BRIDGE_ACTIONS,
} as const;

export const DESKTOP_BRIDGE_EVENTS = {
  ...SHELL_BRIDGE_EVENTS,
  "connections.changed": {
    topic: "connections.changed",
    subscribeMethod: "connectionsChanged",
    audience: "main",
    _payload: undefined as unknown as {
      readonly all: readonly BridgeConnectionRecord[];
      readonly homeId: string | null;
    },
  },
  "connections.externalAdd": {
    topic: "connections.externalAdd",
    subscribeMethod: "connectionsExternalAdd",
    audience: "main",
    _payload: undefined as unknown as BridgeExternalAddResult,
  },
} as const;

export type DesktopBridgeDomains = typeof DESKTOP_BRIDGE_DOMAINS;
export type DesktopBridgeDomainName = keyof DesktopBridgeDomains;

type DomainSpecUnion<D extends DesktopBridgeDomainName> =
  DesktopBridgeDomains[D][keyof DesktopBridgeDomains[D]];

export type DesktopBridgeActionSpec = DomainSpecUnion<DesktopBridgeDomainName>;
export type DesktopBridgeActionName = DesktopBridgeActionSpec["name"];

export type ActionSpecByName<TName extends DesktopBridgeActionName> = Extract<
  DesktopBridgeActionSpec,
  { readonly name: TName }
>;

export type DesktopBridgeActionArgs<TName extends DesktopBridgeActionName> = NonNullable<
  ReturnType<ActionSpecByName<TName>["validate"]>
>;

export type DesktopBridgeActionResult<TName extends DesktopBridgeActionName> =
  ActionSpecByName<TName> extends BridgeActionSpec<string, unknown, infer R> ? R : never;

export const DESKTOP_BRIDGE_ACTION_LIST: readonly DesktopBridgeActionSpec[] = Object.values(
  DESKTOP_BRIDGE_DOMAINS,
).flatMap((catalog) => Object.values(catalog) as DesktopBridgeActionSpec[]);

export const DESKTOP_BRIDGE_ACTIONS_BY_NAME: ReadonlyMap<
  DesktopBridgeActionName,
  DesktopBridgeActionSpec
> = createBridgeActionRegistry(Object.values(DESKTOP_BRIDGE_DOMAINS)) as ReadonlyMap<
  DesktopBridgeActionName,
  DesktopBridgeActionSpec
>;

export type DesktopBridgeEvents = typeof DESKTOP_BRIDGE_EVENTS;
export type DesktopBridgeEventTopic = keyof DesktopBridgeEvents;

export type DesktopBridgeEventPayload<T extends DesktopBridgeEventTopic> =
  DesktopBridgeEvents[T] extends { readonly _payload?: infer P } ? P : never;

/** 메인 프로세스가 반드시 1:1로 구현해야 하는 동작 처리기 표. */
export interface DesktopBridgeCallerContext {
  readonly sender: unknown;
  readonly role: "main" | "detached";
  readonly windowId: string;
  readonly surface: { readonly connectionId: string; readonly surfaceId: string } | null;
}

export type DesktopBridgeHandlers = {
  readonly [K in DesktopBridgeActionName]: (
    args: DesktopBridgeActionArgs<K>,
    caller: DesktopBridgeCallerContext,
  ) => DesktopBridgeActionResult<K> | Promise<DesktopBridgeActionResult<K>>;
};

type SpecArgs<S> = S extends BridgeActionSpec<string, infer A, unknown> ? A : never;
type SpecResult<S> = S extends BridgeActionSpec<string, unknown, infer R> ? R : never;

type DomainClientMethods<TCatalog extends BridgeActionCatalog> = {
  readonly [M in keyof TCatalog]: Record<string, never> extends SpecArgs<TCatalog[M]>
    ? (args?: SpecArgs<TCatalog[M]>) => Promise<SpecResult<TCatalog[M]>>
    : (args: SpecArgs<TCatalog[M]>) => Promise<SpecResult<TCatalog[M]>>;
};

type EventSubscriptionMap = {
  readonly [T in DesktopBridgeEventTopic as DesktopBridgeEvents[T]["subscribeMethod"]]: (
    listener: (payload: DesktopBridgeEventPayload<T>) => void,
  ) => () => void;
};

/** preload가 `window.fleetDesktop`에 노출하는 고정 표면. */
export type DesktopPreloadApi = {
  readonly bootstrap: DesktopBootstrapData;
  readonly on: EventSubscriptionMap;
} & {
  readonly [D in DesktopBridgeDomainName]: DomainClientMethods<DesktopBridgeDomains[D]>;
};
