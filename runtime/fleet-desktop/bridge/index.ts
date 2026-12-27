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
  CHROME_BRIDGE_ACTIONS,
  CHROME_BRIDGE_EVENTS,
  type ChromeSnapshot,
} from "./chrome.js";
import {
  COMPANION_BRIDGE_ACTIONS,
  COMPANION_BRIDGE_EVENTS,
  type CompanionChatBootstrapData,
  type CompanionOverlayBootstrapData,
} from "./companion.js";
import {
  CONNECTIONS_BRIDGE_ACTIONS,
  CONNECTIONS_BRIDGE_EVENTS,
  type BridgeConnectionRecord,
} from "./connections.js";
import {
  PAGES_BRIDGE_ACTIONS,
  PAGES_BRIDGE_EVENTS,
  type BridgePagePresentationEntry,
  type BridgePageSurfaceRef,
  type BridgePageViewport,
} from "./pages.js";
import {
  POPUPS_BRIDGE_ACTIONS,
  type PopupLayerSlotId,
} from "./popups.js";
import {
  SHELL_BRIDGE_ACTIONS,
  SHELL_BRIDGE_EVENTS,
  type BridgeActionCatalog,
  type BridgeActionSpec,
  type BridgeDocumentRole,
  type BridgeInsets,
  type BridgeTitleBarCutouts,
  type BridgeWindowState,
} from "./shell.js";
import {
  STREAM_SENDER_BRIDGE_ACTIONS,
  STREAM_SENDER_BRIDGE_EVENTS,
} from "./stream-sender.js";
import {
  UPDATES_BRIDGE_ACTIONS,
  UPDATES_BRIDGE_EVENTS,
  type BridgeAppUpdateState,
} from "./updates.js";

export * from "./chrome.js";
export * from "./companion.js";
export * from "./connections.js";
export * from "./pages.js";
export * from "./popups.js";
export * from "./shell.js";
export * from "./stream-sender.js";
export * from "./updates.js";

export const BRIDGE_BOOTSTRAP_CHANNEL = "fleet-desktop:bootstrap";
export const BRIDGE_CALL_CHANNEL = "fleet-desktop:call";
export const BRIDGE_EVENT_CHANNEL = "fleet-desktop:event";

export type BridgeRejectionReason =
  | "unauthorized_frame"
  | "unknown_action"
  | "invalid_args"
  | "rate_limited";

export function bridgeRejectionError(reason: BridgeRejectionReason): Error {
  return new Error(`bridge_rejected:${reason}`);
}

// ─── Bootstrap & Shared DTOs (bridge-needs-screen.md §1) ──────────────────────

export type DesktopPlatform = "darwin" | "win32" | "unknown";

export interface DesktopBootstrapData {
  readonly schemaVersion: 1;
  readonly platform: DesktopPlatform;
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
    readonly startupId?: string;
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
    readonly states?: readonly (
      Pick<import("./shell.js").BridgeManagedConsoleDetails, "target" | "lifecycle" | "actions">
      & Partial<Pick<import("./shell.js").BridgeManagedConsoleDetails, "management" | "version" | "unverified" | "failure">>
      & { readonly phase?: import("@fleet-console/protocol/lifecycle/management").ConsoleManagedPhase | null }
    )[];
    readonly targets: readonly string[];
    readonly canAddManaged: boolean;
    /** This Desktop can install the Console on a server over SSH. Absent in shells older than the feature. */
    readonly canAddServers?: boolean;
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
  readonly companion: {
    readonly enabled: boolean;
    /** 새 데스크톱 앱은 콘솔이 열려 있을 때도 컴패니언 제독을 상시 띄운다. 옛 앱에서는 비어 있다. */
    readonly alwaysOn?: boolean;
    readonly snoozed?: boolean;
    readonly flowOpen?: boolean;
    readonly flowConnectionId?: string | null;
    readonly shortcut?: import("./companion.js").CompanionShortcutState;
    readonly serverConnectionId?: string | null;
  };
  readonly popupLayer: {
    readonly mode: "same-document" | "view-pool" | "child-window";
    readonly layerUrl?: string;
    readonly slots?: readonly PopupLayerSlotId[];
  };
}

export type AnyDesktopBootstrapData =
  | DesktopBootstrapData
  | DetachedWindowBootstrapData
  | CompanionOverlayBootstrapData
  | CompanionChatBootstrapData;

/** 떼어낸 브라우저 창 문서(`fleet-desktop://app/browser-window.html`) 전용 최소 부트스트랩. */
export interface DetachedWindowBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "browser-window";
  readonly platform: DesktopPlatform;
  readonly surface: BridgePageSurfaceRef;
  readonly locale: string;
  readonly theme: "dark" | "light";
  readonly storage: {
    readonly entries: Readonly<Record<string, string>>;
  };
  readonly titleBar: {
    readonly cutouts: BridgeTitleBarCutouts;
  };
  readonly fonts: {
    readonly scale: number;
  };
  readonly initialSnapshot?: ChromeSnapshot;
  readonly popupLayer: {
    readonly mode: "same-document" | "view-pool" | "child-window";
    readonly layerUrl?: string;
    readonly slots?: readonly PopupLayerSlotId[];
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
 * 처리기가 구현된 도메인만 활성 등록부에 올린다.
 */
export const DESKTOP_BRIDGE_DOMAINS = {
  shell: SHELL_BRIDGE_ACTIONS,
  connections: CONNECTIONS_BRIDGE_ACTIONS,
  pages: PAGES_BRIDGE_ACTIONS,
  popups: POPUPS_BRIDGE_ACTIONS,
  chrome: CHROME_BRIDGE_ACTIONS,
  updates: UPDATES_BRIDGE_ACTIONS,
  companion: COMPANION_BRIDGE_ACTIONS,
  streamSender: STREAM_SENDER_BRIDGE_ACTIONS,
} as const;

export const DESKTOP_BRIDGE_EVENTS = {
  ...SHELL_BRIDGE_EVENTS,
  ...CONNECTIONS_BRIDGE_EVENTS,
  ...PAGES_BRIDGE_EVENTS,
  ...CHROME_BRIDGE_EVENTS,
  ...UPDATES_BRIDGE_EVENTS,
  ...COMPANION_BRIDGE_EVENTS,
  ...STREAM_SENDER_BRIDGE_EVENTS,
} as const;

export type DesktopBridgeDomains = typeof DESKTOP_BRIDGE_DOMAINS;
export type DesktopBridgeDomainName = keyof DesktopBridgeDomains;

type DomainSpecUnion<D extends DesktopBridgeDomainName> =
  D extends unknown ? DesktopBridgeDomains[D][keyof DesktopBridgeDomains[D]] : never;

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
  readonly role: BridgeDocumentRole;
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

type NonMainActionName =
  | "connections.socketSendPresence"
  | "companion.setPointerPassthrough"
  | "companion.openExternal"
  | "companion.talk"
  | "companion.setQuickSize"
  | "companion.setDeck"
  | "companion.pickImages"
  | "companion.pointerPressed"
  | "companion.wordsShown"
  | "companion.resizeChat"
  | "companion.moveChat"
  | "companion.enlargeChat"
  | "companion.chatHop"
  | "companion.savePosition"
  | "companion.chatReady"
  | "companion.setSnoozed"
  | "companion.resetPosition"
  | "companion.selectDisplay"
  | "companion.dragToDisplay"
  | "companion.stood"
  | "companion.displayDrawn"
  | "companion.reportAnchor"
  | "companion.reportFlowOpen";
type NonMainEventTopic =
  | "chrome.presenceEvent"
  | "companion.displayChanged"
  | "companion.chatTargetChanged"
  | "companion.themeChanged"
  | "companion.localeChanged"
  | "companion.appearanceInvalidated"
  | "companion.pointerChanged"
  | "companion.summonRequested"
  | "companion.positionReset"
  | "companion.preferencesChanged"
  | "companion.powerPaused";

type MainDomainClientMethods<TCatalog extends BridgeActionCatalog> = {
  readonly [M in keyof TCatalog as TCatalog[M]["name"] extends NonMainActionName ? never : M]:
    Record<string, never> extends SpecArgs<TCatalog[M]>
      ? (args?: SpecArgs<TCatalog[M]>) => Promise<SpecResult<TCatalog[M]>>
      : (args: SpecArgs<TCatalog[M]>) => Promise<SpecResult<TCatalog[M]>>;
};

type MainDesktopBridgeEventTopic = Exclude<DesktopBridgeEventTopic, NonMainEventTopic>;

type EventSubscriptionMap = {
  readonly [T in MainDesktopBridgeEventTopic as DesktopBridgeEvents[T]["subscribeMethod"]]: (
    listener: (payload: DesktopBridgeEventPayload<T>) => void,
  ) => () => void;
};

/** preload가 메인 화면 문서(`index.html`)의 `window.fleetDesktop`에 노출하는 고정 표면. */
export type DesktopPreloadApi = {
  readonly bootstrap: DesktopBootstrapData;
  readonly on: EventSubscriptionMap;
} & {
  readonly [D in DesktopBridgeDomainName]: MainDomainClientMethods<DesktopBridgeDomains[D]>;
};
