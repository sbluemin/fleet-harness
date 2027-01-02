import type { BridgeDocumentRole } from "./shell.js";

/**
 * Fleet Browser chrome bridge contract shared by main, preload, and renderer.
 *
 * Pure TypeScript only — MUST NOT import Node, DOM, or Electron modules.
 * Every action declares its fixed name, runtime argument validator, and token-bucket budget so
 * main can enforce a 1:1 handler table and validate every call from `fleet-desktop://app`.
 *
 * Security invariants:
 * - Password plaintext NEVER appears in any snapshot, action argument, or action result.
 *   Local password reveal sends only the target CSS rectangle (`chrome.setPasswordRevealRect`)
 *   so main can overlay a scriptless, preloadless text-only view.
 * - No server host, port, address, origin, or fingerprint crosses this contract.
 */

import {
  isDesktopBrowserHandoffOutcome,
  isDesktopBrowserTabAlias,
  isDesktopBrowserViewportDisplayScale,
  type DesktopBrowserActiveAction,
  type DesktopBrowserAttention,
  type DesktopBrowserChrome,
  type DesktopBrowserChromeSpace,
  type DesktopBrowserChromeTab,
  type DesktopBrowserControl,
  type DesktopBrowserHandoffOutcome,
  type DesktopBrowserPageDialog,
  type DesktopBrowserPointer,
  type DesktopBrowserSpaceKind,
  type DesktopBrowserSpaceOperator,
  type DesktopBrowserTabViewport,
  type DesktopBrowserViewportDisplayScale,
  type DesktopBrowserViewportPreset,
} from "@fleet-console/protocol/desktop/browser-chrome";
import {
  isRemoteBrowserInputBatch,
  isViewerCaptureQuality,
  type RemoteBrowserFileChooserPrompt,
  type RemoteBrowserInputEvent,
  type RemoteBrowserPasswordPrompt,
  type RemoteBrowserPermissionPrompt,
  type RemoteBrowserSelectPopup,
  type ViewerCaptureQuality,
} from "@fleet-console/protocol/desktop/browser-remote";
import {
  PRESENCE_EVENTS,
  parsePresenceActivityClientPayload,
  parsePresenceClickClientPayload,
  parsePresenceCursorClientPayload,
  type PresenceActivityClientPayload,
  type PresenceClickClientPayload,
  type PresenceCursorClientPayload,
} from "@fleet-console/protocol/foundation/presence/contract";
import {
  isRemoteStreamCapabilities,
  isRemoteStreamFallbackReason,
  isRemoteStreamKeyframeReason,
  isRemoteStreamVideoCodec,
  type RemoteStreamCapabilities,
  type RemoteStreamFallbackReason,
  type RemoteStreamKeyframeReason,
  type RemoteStreamVideoCodec,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import { CONNECTION_ID_PATTERN } from "./connections.js";
import type { BridgeEventAudience, BridgeEventSpec } from "./shell.js";

export type {
  DesktopBrowserActiveAction,
  DesktopBrowserAttention,
  DesktopBrowserChrome,
  DesktopBrowserChromeSpace,
  DesktopBrowserChromeTab,
  DesktopBrowserControl,
  DesktopBrowserHandoffOutcome,
  DesktopBrowserPageDialog,
  DesktopBrowserPointer,
  DesktopBrowserSpaceKind,
  DesktopBrowserSpaceOperator,
  DesktopBrowserTabViewport,
  DesktopBrowserViewportDisplayScale,
  DesktopBrowserViewportPreset,
};

// ---------- Common Types ----------

export type ChromeLang = "ko" | "en";
export type ChromeTabsOrientation = "vertical" | "horizontal";
export type ChromeSurfaceMode = "pane" | "window";

/** Mouse/wheel event forwarded while a 1:1 fixed viewport is panned inside a smaller pane. */
export interface ChromeViewportPanInput {
  readonly surface: ChromeSurfaceRef;
  readonly type: "down" | "up" | "move" | "wheel";
  readonly x: number;
  readonly y: number;
  readonly button?: 0 | 1 | 2;
  readonly buttons?: number;
  readonly clickCount?: number;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly modifiers?: number;
}

/** Identifies one Fleet Browser surface belonging to one registered server connection. */
export interface ChromeSurfaceRef {
  readonly connectionId: string;
  readonly surfaceId: string;
}

/** CSS pixel rectangle relative to the document viewport. */
export interface ChromeCssRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Token-bucket rate limit metadata enforced by the main-process bridge dispatcher. */
export interface ChromeBridgeBudget {
  readonly capacity: number;
  readonly refillPerSecond: number;
}

export interface ChromeSuggestion {
  readonly value: string;
  readonly title: string;
  readonly favicon: string | null;
  readonly history: boolean;
}

export interface ChromeSuggestSettings {
  readonly enabled: boolean;
  readonly prompted: boolean;
  readonly saving: boolean;
  readonly failed: boolean;
}

export interface ChromeSuggestResult {
  readonly suggestions: readonly ChromeSuggestion[];
  readonly settings: ChromeSuggestSettings | null;
}

export interface ChromeImportSources {
  readonly available: boolean;
  readonly reason: "chrome_required" | "no_profiles" | "access_denied" | "read_failed" | "machine_off" | null;
  readonly profiles: readonly {
    readonly id: string;
    readonly name: string;
    readonly account: string | null;
  }[];
}

export interface ChromeImportResult {
  readonly cookies: number;
  readonly history: number;
  readonly cookiesFailed: boolean;
  readonly historyFailed: boolean;
}

export interface ChromeCaptureResult {
  readonly data: string;
  readonly mime: "image/png" | "image/jpeg";
  readonly width: number;
  readonly height: number;
}

/** Content-Type of the surface/tab-bound local remote stream downlink (`fleet-desktop://app/chrome-frames/...`). */
export const CHROME_REMOTE_STREAM_CONTENT_TYPE = "application/x-fleet-remote-stream" as const;

/**
 * Single-use, short-lived local channel key bound to (caller window, surface, tabId)
 * for opening the app-scheme remote frame stream (`fleet-desktop://app/chrome-frames/...`).
 * Never a server credential, origin, or cookie.
 */
export interface ChromeRemoteFrameTicket {
  readonly ticket: string;
  readonly expiresInMs: number;
}

/** Enum-only upstream control commands permitted from docked or detached remote browser surfaces. */
export type ChromeRemoteStreamControlInput =
  | {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly action: "capabilities";
      readonly capabilities: RemoteStreamCapabilities;
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly action: "request-keyframe";
      readonly reason: RemoteStreamKeyframeReason;
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly action: "fallback-request";
      readonly reason: RemoteStreamFallbackReason;
      readonly codec?: RemoteStreamVideoCodec;
    };

export interface ChromeControlPointer {
  readonly x: number;
  readonly y: number;
  readonly kind: "move" | "click" | "type" | "scroll";
  readonly seq: number;
  readonly actor: string;
}

export type ChromeControlTargetScope = "current-tab" | "other-tab";

export interface ChromeControl {
  readonly holder: "agent" | "user";
  readonly spaceId: string;
  readonly reason: string | null;
  readonly attention?: DesktopBrowserAttention | null;
  readonly activeAction?: DesktopBrowserActiveAction | null;
  /** V2: `holder === "agent"`일 때 현재 표시 탭이 실제 대상인지(`current-tab`) 다른 탭인지(`other-tab`). 생략 시 `current-tab`. */
  readonly targetScope?: ChromeControlTargetScope;
  /** V2: `holder === "agent"`일 때 주 대상 탭 id(`other-tab`이면 이동 대상 탭). */
  readonly targetTabId?: string | null;
  /** V1/V2: 대상 탭(들)을 조작 중인 대표 에이전트 이름(작업 사이에도 작업자 이름 유지). */
  readonly activeActor?: string | null;
  /** V1/V2: 대상 탭(들)을 동시에 조작 중인 중복 제거된 에이전트 이름 목록. */
  readonly activeActors?: readonly string[];
  readonly pointer: ChromeControlPointer | null;
}

/**
 * Masked password save/update prompt pushed to the chrome renderer.
 * Intentionally omits plaintext `password` — see lane design section 6.1 (item 2).
 */
export interface ChromePasswordPromptSummary {
  readonly id: string;
  readonly tabId?: string;
  readonly mode: "save" | "update";
  readonly origin: string;
  readonly username: string;
  readonly maskedLength: number;
  readonly hasPassword: boolean;
  /** True only for a local managed Desktop prompt where main can overlay an isolated text view. */
  readonly canReveal: boolean;
}

export interface ChromePasswordPickerSummary {
  readonly id?: string;
  readonly tabId?: string;
  readonly origin: string;
  readonly usernames: readonly string[];
  readonly origins?: readonly string[];
}

export interface ChromeInfoNotice {
  readonly text: string;
  readonly action?: {
    readonly label: string;
    readonly defaultProfile: string | null;
  };
}

export interface ChromeViewOnly {
  /** Display-only label prepared by main (never a raw host/port/address). */
  readonly place: string;
  readonly status: "connected" | "manager_disconnected" | "unmanaged";
  readonly control?: boolean;
  readonly shortcuts?: readonly string[];
  readonly selectPopup?: RemoteBrowserSelectPopup | null;
  readonly permissionPrompts?: readonly RemoteBrowserPermissionPrompt[];
  readonly passwordPrompt?: RemoteBrowserPasswordPrompt | null;
  readonly fileChooser?: RemoteBrowserFileChooserPrompt | null;
  readonly viewerQuality?: ViewerCaptureQuality;
}

/**
 * Full snapshot pushed from main to renderer on topic `chrome.snapshot`.
 * Contains no password plaintext and no raw server network coordinates.
 */
export interface ChromeSnapshot {
  /** The displayed native page stopped receiving its main document after commit. */
  readonly incomplete?: boolean;
  readonly surface: ChromeSurfaceRef;
  readonly lang: ChromeLang;
  readonly platform: string;
  readonly mode: ChromeSurfaceMode;
  readonly chrome: DesktopBrowserChrome | null;
  readonly spaceId: string;
  readonly pinned: boolean;
  readonly orientation: ChromeTabsOrientation;
  readonly autoExpand: boolean;
  /** Left cutout reserved for native window buttons (CSS px, zoom already divided). */
  readonly leading: number;
  /** Right cutout reserved for native window buttons (CSS px, zoom already divided). */
  readonly trailing: number;
  /** Screen document zoom factor for coordinate transforms (annotator, agent cursor). */
  readonly zoom: number;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly info: ChromeInfoNotice | null;
  readonly suggest: ChromeSuggestSettings | null;
  readonly captureAvailable: boolean;
  readonly importUnavailable: boolean;
  /** Present for a browser on an SSH or WSL machine: whether it keeps sign-ins follows this computer's setting. */
  readonly profileFollowsHome?: true;
  readonly draft: string | null;
  readonly control: ChromeControl | null;
  readonly pageDialogFocus?: number;
  readonly passwordPrompt: ChromePasswordPromptSummary | null;
  readonly passwordPicker: ChromePasswordPickerSummary | null;
  readonly viewOnly: ChromeViewOnly | null;
  /** Name of the machine this window belongs to. Absent while the fleet has only one machine. */
  readonly machineName?: string;
}

/** Presence stream event pushed exclusively to a detached browser window for its bound surface. */
export type ChromePresenceEventPayload =
  | {
      readonly surface: ChromeSurfaceRef;
      readonly kind: "state";
      readonly state: "connecting" | "open" | "closed";
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly kind: "event";
      readonly event: string;
      readonly data: string;
    };

/** Strictly validated presence C->S frame sent from a detached browser window for its bound surface. */
export type ChromePresenceSendInput =
  | {
      readonly surface: ChromeSurfaceRef;
      readonly event: typeof PRESENCE_EVENTS.activity;
      readonly data: PresenceActivityClientPayload;
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly event: typeof PRESENCE_EVENTS.cursor;
      readonly data: PresenceCursorClientPayload;
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly event: typeof PRESENCE_EVENTS.click;
      readonly data: PresenceClickClientPayload;
    };

export type ChromeFindInPageInput =
  | {
      readonly surface: ChromeSurfaceRef;
      readonly action: "find";
      readonly text: string;
      readonly forward?: boolean;
      readonly findNext?: boolean;
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly action: "stop";
    };

export interface ChromeFindInPageResult {
  readonly activeMatchOrdinal: number;
  readonly matches: number;
}

export type ChromeWindowCommand = "focus-address" | "find-in-page" | "find-next" | "find-prev" | "new-tab";

export interface ChromeCommandEventPayload {
  readonly surface: ChromeSurfaceRef;
  readonly command: ChromeWindowCommand;
}

/** Push event topics owned by chrome on channel `fleet-desktop:event`. */
export const CHROME_BRIDGE_TOPICS = {
  snapshot: "chrome.snapshot",
  presenceEvent: "chrome.presenceEvent",
  command: "chrome.command",
} as const;

export type ChromeBridgeTopic = (typeof CHROME_BRIDGE_TOPICS)[keyof typeof CHROME_BRIDGE_TOPICS];

// ---------- Runtime Argument Validators ----------

const PROFILES = new Set<unknown>([null, "default"]);
const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/u;
const PARTICIPANT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStr = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;

const isNonEmptyStr = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

const isSafeId = (value: unknown): value is string =>
  typeof value === "string" && SAFE_ID_RE.test(value);

const isParticipantId = (value: unknown): value is string =>
  typeof value === "string" && PARTICIPANT_ID_RE.test(value);

const isFiniteInRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

export function validateSurfaceRef(value: unknown): ChromeSurfaceRef | null {
  if (!isRecord(value)) return null;
  if (typeof value.connectionId !== "string" || !CONNECTION_ID_PATTERN.test(value.connectionId)) return null;
  if (!isSafeId(value.surfaceId)) return null;
  return { connectionId: value.connectionId, surfaceId: value.surfaceId };
}

function validateSurfaceOnly(raw: unknown): { readonly surface: ChromeSurfaceRef } | null {
  if (!isRecord(raw)) return null;
  const surface = validateSurfaceRef(raw.surface);
  return surface ? { surface } : null;
}

function validateCssRect(value: unknown): ChromeCssRect | null {
  if (!isRecord(value)) return null;
  if (
    !isFiniteInRange(value.x, 0, 16_384)
    || !isFiniteInRange(value.y, 0, 16_384)
    || !isFiniteInRange(value.width, 1, 4_096)
    || !isFiniteInRange(value.height, 1, 4_096)
  ) {
    return null;
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

function validateOptionalPromptIds(
  raw: Record<string, unknown>,
): { readonly promptId?: string; readonly tabId?: string } | null {
  let promptId: string | undefined;
  let tabId: string | undefined;
  if (raw.promptId !== undefined) {
    if (!isSafeId(raw.promptId)) return null;
    promptId = raw.promptId;
  }
  if (raw.tabId !== undefined) {
    if (!isSafeId(raw.tabId)) return null;
    tabId = raw.tabId;
  }
  return { ...(promptId !== undefined ? { promptId } : {}), ...(tabId !== undefined ? { tabId } : {}) };
}

// ---------- Fixed Bridge Action Specifications ----------

export interface ChromeActionSpec<TName extends string, TArgs, TResult = void> {
  readonly name: TName;
  readonly validate: (raw: unknown) => TArgs | null;
  readonly budget: ChromeBridgeBudget;
  readonly detachedAllowed: boolean;
  readonly allowedRoles?: readonly BridgeDocumentRole[];
  /** Phantom type marker for extracting result types from the catalog. */
  readonly _result?: TResult;
}

function defineAction<TName extends string, TArgs, TResult = void>(
  spec: Omit<ChromeActionSpec<TName, TArgs, TResult>, "_result">,
): ChromeActionSpec<TName, TArgs, TResult> {
  return spec;
}

interface ChromeControlArgs {
  readonly surface: ChromeSurfaceRef;
  readonly control: "take" | "return" | "stop" | "extend";
  readonly extendMs?: number;
  readonly outcome?: DesktopBrowserHandoffOutcome;
  readonly participantId?: string;
  readonly spaceId?: string;
}

export const CHROME_BRIDGE_ACTIONS = {
  navigate: defineAction({
    name: "chrome.navigate",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly url: string } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isStr(raw.url, 4096)) return null;
      return { surface, url: raw.url };
    },
  }),

  newTab: defineAction<"chrome.newTab", { readonly surface: ChromeSurfaceRef }, string | void>({
    name: "chrome.newTab",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: true,
    validate: validateSurfaceOnly,
  }),

  selectTab: defineAction({
    name: "chrome.selectTab",
    budget: { capacity: 20, refillPerSecond: 10 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly tabId: string } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.tabId)) return null;
      return { surface, tabId: raw.tabId };
    },
  }),

  setTabAlias: defineAction({
    name: "chrome.setTabAlias",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly tabId: string; readonly alias: string } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.tabId) || !isDesktopBrowserTabAlias(raw.alias)) return null;
      return { surface, tabId: raw.tabId, alias: raw.alias };
    },
  }),

  closeTab: defineAction({
    name: "chrome.closeTab",
    budget: { capacity: 20, refillPerSecond: 10 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly tabId: string } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.tabId)) return null;
      return { surface, tabId: raw.tabId };
    },
  }),

  selectSpace: defineAction({
    name: "chrome.selectSpace",
    budget: { capacity: 15, refillPerSecond: 5 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly spaceId: string } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.spaceId)) return null;
      return { surface, spaceId: raw.spaceId };
    },
  }),

  setStripPrefs: defineAction({
    name: "chrome.setStripPrefs",
    budget: { capacity: 10, refillPerSecond: 5 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly pinned?: boolean;
      readonly orientation?: ChromeTabsOrientation;
      readonly autoExpand?: boolean;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      const patch: {
        pinned?: boolean;
        orientation?: ChromeTabsOrientation;
        autoExpand?: boolean;
      } = {};
      if (raw.pinned !== undefined) {
        if (typeof raw.pinned !== "boolean") return null;
        patch.pinned = raw.pinned;
      }
      if (raw.orientation !== undefined) {
        if (raw.orientation !== "vertical" && raw.orientation !== "horizontal") return null;
        patch.orientation = raw.orientation;
      }
      if (raw.autoExpand !== undefined) {
        if (typeof raw.autoExpand !== "boolean") return null;
        patch.autoExpand = raw.autoExpand;
      }
      if (patch.pinned === undefined && patch.orientation === undefined && patch.autoExpand === undefined) {
        return null;
      }
      return { surface, ...patch };
    },
  }),

  requestHide: defineAction({
    name: "chrome.requestHide",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: validateSurfaceOnly,
  }),

  openExternal: defineAction({
    name: "chrome.openExternal",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: validateSurfaceOnly,
  }),

  setDraft: defineAction({
    name: "chrome.setDraft",
    budget: { capacity: 30, refillPerSecond: 15 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly value: string | null } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      if (raw.value !== null && !isStr(raw.value, 4096)) return null;
      return { surface, value: raw.value };
    },
  }),

  suggest: defineAction<"chrome.suggest", { readonly surface: ChromeSurfaceRef; readonly query: string }, ChromeSuggestResult>({
    name: "chrome.suggest",
    budget: { capacity: 15, refillPerSecond: 8 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isStr(raw.query, 2048)) return null;
      return { surface, query: raw.query };
    },
  }),

  setSuggestEnabled: defineAction<
    "chrome.setSuggestEnabled",
    { readonly surface: ChromeSurfaceRef; readonly enabled: boolean },
    { readonly enabled: boolean; readonly prompted: boolean } | null
  >({
    name: "chrome.setSuggestEnabled",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || typeof raw.enabled !== "boolean") return null;
      return { surface, enabled: raw.enabled };
    },
  }),

  captureScreenshot: defineAction<
    "chrome.captureScreenshot",
    { readonly surface: ChromeSurfaceRef },
    ChromeCaptureResult | null
  >({
    name: "chrome.captureScreenshot",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: validateSurfaceOnly,
  }),

  annotateInspect: defineAction<
    "chrome.annotateInspect",
    { readonly surface: ChromeSurfaceRef; readonly x: number; readonly y: number },
    unknown
  >({
    name: "chrome.annotateInspect",
    budget: { capacity: 30, refillPerSecond: 20 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isFiniteInRange(raw.x, 0, 16_384) || !isFiniteInRange(raw.y, 0, 16_384)) return null;
      return { surface, x: raw.x, y: raw.y };
    },
  }),

  deliverAttachment: defineAction<
    "chrome.deliverAttachment",
    | { readonly surface: ChromeSurfaceRef; readonly kind: "screenshot"; readonly capture: true }
    | { readonly surface: ChromeSurfaceRef; readonly kind: "screenshot" | "annotation"; readonly pngBase64: string },
    { readonly delivered: boolean }
  >({
    name: "chrome.deliverAttachment",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      if (raw.kind !== "screenshot" && raw.kind !== "annotation") return null;
      if (raw.kind === "screenshot" && raw.capture === true) return { surface, kind: raw.kind, capture: true };
      if (!isNonEmptyStr(raw.pngBase64, 3_500_000)) return null;
      return { surface, kind: raw.kind, pngBase64: raw.pngBase64 };
    },
  }),

  setViewport: defineAction({
    name: "chrome.setViewport",
    budget: { capacity: 20, refillPerSecond: 10 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly preset?: "responsive" | "mobile" | "tablet";
      readonly width?: number;
      readonly height?: number;
      readonly displayScale?: DesktopBrowserViewportDisplayScale;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      let preset: "responsive" | "mobile" | "tablet" | undefined;
      if (raw.preset !== undefined) {
        if (raw.preset !== "responsive" && raw.preset !== "mobile" && raw.preset !== "tablet") return null;
        preset = raw.preset;
      }
      let displayScale: DesktopBrowserViewportDisplayScale | undefined;
      if (raw.displayScale !== undefined) {
        if (!isDesktopBrowserViewportDisplayScale(raw.displayScale)) return null;
        displayScale = raw.displayScale;
      }
      const sized = raw.width !== undefined || raw.height !== undefined;
      if (!sized) {
        if (preset === undefined && displayScale === undefined) return null;
        return {
          surface,
          ...(preset !== undefined ? { preset } : {}),
          ...(displayScale !== undefined ? { displayScale } : {}),
        };
      }
      if (preset === undefined) return null;
      const width = raw.width;
      const height = raw.height;
      if (
        typeof width !== "number"
        || typeof height !== "number"
        || !Number.isInteger(width)
        || !Number.isInteger(height)
        || width < 1
        || width > 3840
        || height < 1
        || height > 2400
      ) {
        return null;
      }
      return {
        surface,
        preset,
        width,
        height,
        ...(displayScale !== undefined ? { displayScale } : {}),
      };
    },
  }),

  setViewportPan: defineAction({
    name: "chrome.setViewportPan",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly x: number; readonly y: number } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isFiniteInRange(raw.x, 0, 4_096) || !isFiniteInRange(raw.y, 0, 4_096)) return null;
      return { surface, x: Math.round(raw.x), y: Math.round(raw.y) };
    },
  }),

  sendViewportPanInput: defineAction({
    name: "chrome.sendViewportPanInput",
    budget: { capacity: 240, refillPerSecond: 120 },
    detachedAllowed: true,
    validate: (raw): ChromeViewportPanInput | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      if (raw.type !== "down" && raw.type !== "up" && raw.type !== "move" && raw.type !== "wheel") return null;
      if (!isFiniteInRange(raw.x, 0, 4_096) || !isFiniteInRange(raw.y, 0, 4_096)) return null;
      const out: {
        surface: ChromeSurfaceRef;
        type: "down" | "up" | "move" | "wheel";
        x: number;
        y: number;
        button?: 0 | 1 | 2;
        buttons?: number;
        clickCount?: number;
        deltaX?: number;
        deltaY?: number;
        modifiers?: number;
      } = { surface, type: raw.type, x: Math.round(raw.x), y: Math.round(raw.y) };
      if (raw.button !== undefined) {
        if (raw.button !== 0 && raw.button !== 1 && raw.button !== 2) return null;
        out.button = raw.button;
      }
      if (raw.buttons !== undefined) {
        if (typeof raw.buttons !== "number" || !Number.isInteger(raw.buttons) || raw.buttons < 0 || raw.buttons > 31) return null;
        out.buttons = raw.buttons;
      }
      if (raw.clickCount !== undefined) {
        if (typeof raw.clickCount !== "number" || !Number.isInteger(raw.clickCount) || raw.clickCount < 0 || raw.clickCount > 3) return null;
        out.clickCount = raw.clickCount;
      }
      if (raw.deltaX !== undefined) {
        if (!isFiniteInRange(raw.deltaX, -10_000, 10_000)) return null;
        out.deltaX = Math.round(raw.deltaX);
      }
      if (raw.deltaY !== undefined) {
        if (!isFiniteInRange(raw.deltaY, -10_000, 10_000)) return null;
        out.deltaY = Math.round(raw.deltaY);
      }
      if (raw.modifiers !== undefined) {
        if (typeof raw.modifiers !== "number" || !Number.isInteger(raw.modifiers) || raw.modifiers < 0 || raw.modifiers > 15) return null;
        out.modifiers = raw.modifiers;
      }
      return out;
    },
  }),

  setViewerQuality: defineAction({
    name: "chrome.setViewerQuality",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly quality: ViewerCaptureQuality } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isViewerCaptureQuality(raw.quality)) return null;
      return { surface, quality: raw.quality };
    },
  }),

  setProfile: defineAction({
    name: "chrome.setProfile",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly profile: string | null } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !PROFILES.has(raw.profile)) return null;
      return { surface, profile: raw.profile as string | null };
    },
  }),

  setDefaultProfile: defineAction({
    name: "chrome.setDefaultProfile",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: (raw): { readonly surface: ChromeSurfaceRef; readonly profile: string | null } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !PROFILES.has(raw.profile)) return null;
      return { surface, profile: raw.profile as string | null };
    },
  }),

  listImportSources: defineAction<
    "chrome.listImportSources",
    { readonly surface: ChromeSurfaceRef },
    ChromeImportSources
  >({
    name: "chrome.listImportSources",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: validateSurfaceOnly,
  }),

  importChromeProfile: defineAction<
    "chrome.importChromeProfile",
    { readonly surface: ChromeSurfaceRef; readonly profileId: string },
    ChromeImportResult | null
  >({
    name: "chrome.importChromeProfile",
    budget: { capacity: 3, refillPerSecond: 0.5 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isNonEmptyStr(raw.profileId, 200)) return null;
      return { surface, profileId: raw.profileId };
    },
  }),

  clearProfile: defineAction({
    name: "chrome.clearProfile",
    budget: { capacity: 3, refillPerSecond: 0.5 },
    detachedAllowed: true,
    validate: validateSurfaceOnly,
  }),

  answerPageDialog: defineAction({
    name: "chrome.answerPageDialog",
    budget: { capacity: 10, refillPerSecond: 5 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly dialogId: string;
      readonly accept: boolean;
      readonly promptText?: string;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.tabId) || !isSafeId(raw.dialogId) || typeof raw.accept !== "boolean") return null;
      if (raw.promptText !== undefined) {
        if (!isStr(raw.promptText, 4096)) return null;
        return { surface, tabId: raw.tabId, dialogId: raw.dialogId, accept: raw.accept, promptText: raw.promptText };
      }
      return { surface, tabId: raw.tabId, dialogId: raw.dialogId, accept: raw.accept };
    },
  }),

  setControl: defineAction<"chrome.setControl", ChromeControlArgs, "tab" | "space" | void>({
    name: "chrome.setControl",
    budget: { capacity: 10, refillPerSecond: 3 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (
        !surface
        || (raw.control !== "take" && raw.control !== "return" && raw.control !== "stop" && raw.control !== "extend")
      ) {
        return null;
      }
      const result: {
        surface: ChromeSurfaceRef;
        control: "take" | "return" | "stop" | "extend";
        extendMs?: number;
        outcome?: DesktopBrowserHandoffOutcome;
        participantId?: string;
        spaceId?: string;
      } = { surface, control: raw.control };
      if (raw.outcome !== undefined) {
        if (raw.control !== "return" || !isDesktopBrowserHandoffOutcome(raw.outcome)) {
          return null;
        }
        result.outcome = raw.outcome;
      }
      if (raw.extendMs !== undefined) {
        if (typeof raw.extendMs !== "number" || !Number.isInteger(raw.extendMs) || raw.extendMs < 1_000 || raw.extendMs > 600_000) {
          return null;
        }
        result.extendMs = raw.extendMs;
      }
      if (raw.participantId !== undefined) {
        if (raw.control !== "stop" || !isParticipantId(raw.participantId)) {
          return null;
        }
        result.participantId = raw.participantId;
      }
      if (raw.spaceId !== undefined) {
        if (!isParticipantId(raw.spaceId)) {
          return null;
        }
        result.spaceId = raw.spaceId;
      }
      return result;
    },
  }),

  sendRemoteInput: defineAction({
    name: "chrome.sendRemoteInput",
    budget: { capacity: 120, refillPerSecond: 120 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly seq: number;
      readonly events: readonly RemoteBrowserInputEvent[];
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || typeof raw.seq !== "number" || !Array.isArray(raw.events)) return null;
      const candidate = { tabId: raw.tabId, seq: raw.seq, events: raw.events };
      if (!isRemoteBrowserInputBatch(candidate)) return null;
      return {
        surface,
        tabId: candidate.tabId,
        seq: candidate.seq as number,
        events: candidate.events,
      };
    },
  }),

  answerSelectPopup: defineAction({
    name: "chrome.answerSelectPopup",
    budget: { capacity: 10, refillPerSecond: 5 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly popupId: string;
      readonly tabId: string;
      readonly choice: "choose" | "cancel";
      readonly indices?: readonly number[];
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.popupId) || !isSafeId(raw.tabId)) return null;
      if (raw.choice !== "choose" && raw.choice !== "cancel") return null;
      if (raw.indices !== undefined) {
        if (
          !Array.isArray(raw.indices)
          || raw.indices.length > 1000
          || !raw.indices.every((index) => Number.isSafeInteger(index) && Number(index) >= 0)
        ) {
          return null;
        }
        return { surface, popupId: raw.popupId, tabId: raw.tabId, choice: raw.choice, indices: raw.indices as number[] };
      }
      return { surface, popupId: raw.popupId, tabId: raw.tabId, choice: raw.choice };
    },
  }),

  answerPermission: defineAction({
    name: "chrome.answerPermission",
    budget: { capacity: 10, refillPerSecond: 3 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly promptId: string;
      readonly tabId: string;
      readonly allow: boolean;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.promptId) || !isSafeId(raw.tabId) || typeof raw.allow !== "boolean") return null;
      return { surface, promptId: raw.promptId, tabId: raw.tabId, allow: raw.allow };
    },
  }),

  openFileChooser: defineAction({
    name: "chrome.openFileChooser",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly chooserId: string;
      readonly tabId: string;
      readonly multiple: boolean;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.chooserId) || !isSafeId(raw.tabId) || typeof raw.multiple !== "boolean") return null;
      return { surface, chooserId: raw.chooserId, tabId: raw.tabId, multiple: raw.multiple };
    },
  }),

  cancelFileChooser: defineAction({
    name: "chrome.cancelFileChooser",
    budget: { capacity: 10, refillPerSecond: 3 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly chooserId: string;
      readonly tabId: string;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.chooserId) || !isSafeId(raw.tabId)) return null;
      return { surface, chooserId: raw.chooserId, tabId: raw.tabId };
    },
  }),

  pickPassword: defineAction({
    name: "chrome.pickPassword",
    budget: { capacity: 10, refillPerSecond: 3 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly username: string;
      readonly origin?: string;
      readonly promptId?: string;
      readonly tabId?: string;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isNonEmptyStr(raw.username, 512)) return null;
      const ids = validateOptionalPromptIds(raw);
      if (!ids) return null;
      let origin: string | undefined;
      if (raw.origin !== undefined) {
        if (!isNonEmptyStr(raw.origin, 512)) return null;
        origin = raw.origin;
      }
      return { surface, username: raw.username, ...(origin !== undefined ? { origin } : {}), ...ids };
    },
  }),

  answerPasswordPrompt: defineAction({
    name: "chrome.answerPasswordPrompt",
    budget: { capacity: 10, refillPerSecond: 3 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly decision: "save" | "dismiss" | "never";
      readonly promptId?: string;
      readonly tabId?: string;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      if (raw.decision !== "save" && raw.decision !== "dismiss" && raw.decision !== "never") return null;
      const ids = validateOptionalPromptIds(raw);
      if (!ids) return null;
      return { surface, decision: raw.decision, ...ids };
    },
  }),

  /**
   * Positions or removes main's scriptless isolated password-reveal view over the card slot.
   * Never returns plaintext to the renderer document.
   */
  setPasswordRevealRect: defineAction({
    name: "chrome.setPasswordRevealRect",
    budget: { capacity: 20, refillPerSecond: 10 },
    detachedAllowed: true,
    validate: (raw): {
      readonly surface: ChromeSurfaceRef;
      readonly promptId: string;
      readonly rect: ChromeCssRect | null;
    } | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.promptId)) return null;
      if (raw.rect === null) return { surface, promptId: raw.promptId, rect: null };
      const rect = validateCssRect(raw.rect);
      if (!rect) return null;
      return { surface, promptId: raw.promptId, rect };
    },
  }),

  /**
   * Issues a single-use, short-lived ticket bound to (caller window, surface, tabId) so the
   * authorized document can open the local app-scheme remote frame stream.
   */
  openRemoteFrames: defineAction<
    "chrome.openRemoteFrames",
    { readonly surface: ChromeSurfaceRef; readonly tabId: string },
    ChromeRemoteFrameTicket | null
  >({
    name: "chrome.openRemoteFrames",
    budget: { capacity: 15, refillPerSecond: 5 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.tabId)) return null;
      return { surface, tabId: raw.tabId };
    },
  }),

  /**
   * Sends a surface/tab-scoped enum control signal (`capabilities`, `request-keyframe`,
   * `fallback-request`) to main's upstream remote browser WS without exposing generic sockets.
   */
  remoteStreamControl: defineAction<
    "chrome.remoteStreamControl",
    ChromeRemoteStreamControlInput,
    void
  >({
    name: "chrome.remoteStreamControl",
    budget: { capacity: 30, refillPerSecond: 10 },
    detachedAllowed: true,
    validate: (raw): ChromeRemoteStreamControlInput | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface || !isSafeId(raw.tabId)) return null;
      if (raw.action === "capabilities") {
        if (!isRemoteStreamCapabilities(raw.capabilities)) return null;
        return { surface, tabId: raw.tabId, action: "capabilities", capabilities: raw.capabilities };
      }
      if (raw.action === "request-keyframe") {
        if (!isRemoteStreamKeyframeReason(raw.reason)) return null;
        return { surface, tabId: raw.tabId, action: "request-keyframe", reason: raw.reason };
      }
      if (raw.action === "fallback-request") {
        if (!isRemoteStreamFallbackReason(raw.reason)) return null;
        if (raw.codec !== undefined && !isRemoteStreamVideoCodec(raw.codec)) return null;
        return {
          surface,
          tabId: raw.tabId,
          action: "fallback-request",
          reason: raw.reason,
          ...(raw.codec !== undefined ? { codec: raw.codec } : {}),
        };
      }
      return null;
    },
  }),

  /**
   * Starts or stops the surface-scoped, presence-only events relay for a detached browser window
   * viewing a remote surface without exposing generic `connections.*` sockets.
   */
  setPresenceActive: defineAction<
    "chrome.setPresenceActive",
    { readonly surface: ChromeSurfaceRef; readonly active: boolean },
    { readonly ok: true }
  >({
    name: "chrome.setPresenceActive",
    budget: { capacity: 15, refillPerSecond: 5 },
    detachedAllowed: true,
    validate: (raw) => {
      if (!isRecord(raw) || typeof raw.active !== "boolean") return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      return { surface, active: raw.active };
    },
  }),

  /**
   * Sends a strictly validated presence v1 frame (`presence:activity|cursor|click`) from a detached
   * browser window over its bound surface's presence-only relay.
   */
  sendPresence: defineAction<
    "chrome.sendPresence",
    ChromePresenceSendInput,
    { readonly ok: boolean }
  >({
    name: "chrome.sendPresence",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: true,
    validate: (raw): ChromePresenceSendInput | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      if (raw.event === PRESENCE_EVENTS.activity) {
        const parsed = parsePresenceActivityClientPayload(raw.data);
        return parsed.status === "apply" ? { surface, event: PRESENCE_EVENTS.activity, data: parsed.data } : null;
      }
      if (raw.event === PRESENCE_EVENTS.cursor) {
        const parsed = parsePresenceCursorClientPayload(raw.data);
        return parsed.status === "apply" ? { surface, event: PRESENCE_EVENTS.cursor, data: parsed.data } : null;
      }
      if (raw.event === PRESENCE_EVENTS.click) {
        const parsed = parsePresenceClickClientPayload(raw.data);
        return parsed.status === "apply" ? { surface, event: PRESENCE_EVENTS.click, data: parsed.data } : null;
      }
      return null;
    },
  }),

  /**
   * Runs or clears Chromium's native find-in-page on the active local managed page view.
   * Never operates on agent-locked tabs or remote/view-only surfaces.
   */
  findInPage: defineAction<
    "chrome.findInPage",
    ChromeFindInPageInput,
    ChromeFindInPageResult | null
  >({
    name: "chrome.findInPage",
    budget: { capacity: 60, refillPerSecond: 30 },
    detachedAllowed: true,
    validate: (raw): ChromeFindInPageInput | null => {
      if (!isRecord(raw)) return null;
      const surface = validateSurfaceRef(raw.surface);
      if (!surface) return null;
      if (raw.action === "stop") {
        return { surface, action: "stop" };
      }
      if (raw.action === "find") {
        if (!isNonEmptyStr(raw.text, 512)) return null;
        if (raw.forward !== undefined && typeof raw.forward !== "boolean") return null;
        if (raw.findNext !== undefined && typeof raw.findNext !== "boolean") return null;
        return {
          surface,
          action: "find",
          text: raw.text,
          ...(raw.forward !== undefined ? { forward: raw.forward } : {}),
          ...(raw.findNext !== undefined ? { findNext: raw.findNext } : {}),
        };
      }
      return null;
    },
  }),
} as const;

// ---------- Derived Bridge Types & Lookup Tables ----------

export type ChromeBridgeActionKey = keyof typeof CHROME_BRIDGE_ACTIONS;
export type ChromeBridgeActionSpec = (typeof CHROME_BRIDGE_ACTIONS)[ChromeBridgeActionKey];
export type ChromeBridgeActionName = ChromeBridgeActionSpec["name"];

export type ChromeActionArgs<K extends ChromeBridgeActionKey> = NonNullable<
  ReturnType<(typeof CHROME_BRIDGE_ACTIONS)[K]["validate"]>
>;

export type ChromeActionResult<K extends ChromeBridgeActionKey> =
  (typeof CHROME_BRIDGE_ACTIONS)[K] extends ChromeActionSpec<string, unknown, infer R> ? R : void;

/** Fixed renderer-facing client interface matching `CHROME_BRIDGE_ACTIONS` 1:1. */
export type ChromeBridgeClient = {
  readonly [K in ChromeBridgeActionKey]: (args: ChromeActionArgs<K>) => Promise<ChromeActionResult<K>>;
};

/** Fixed main-process handler table matching `CHROME_BRIDGE_ACTIONS` 1:1. */
export type ChromeBridgeHandlers = {
  readonly [K in ChromeBridgeActionKey]: (args: ChromeActionArgs<K>) => Promise<ChromeActionResult<K>> | ChromeActionResult<K>;
};

export const CHROME_BRIDGE_ACTION_LIST: readonly ChromeBridgeActionSpec[] = Object.values(CHROME_BRIDGE_ACTIONS);

function defineChromeEvent<TTopic extends string, TSubscribeMethod extends string, TPayload>(
  topic: TTopic,
  subscribeMethod: TSubscribeMethod,
  options?: {
    readonly audience?: BridgeEventAudience;
    readonly windowScoped?: boolean;
    readonly surfaceScoped?: boolean;
  },
): BridgeEventSpec<TTopic, TSubscribeMethod, TPayload> {
  return {
    topic,
    subscribeMethod,
    ...(options?.audience !== undefined ? { audience: options.audience } : {}),
    ...(options?.windowScoped !== undefined ? { windowScoped: options.windowScoped } : {}),
    ...(options?.surfaceScoped !== undefined ? { surfaceScoped: options.surfaceScoped } : {}),
  };
}

export const CHROME_BRIDGE_EVENTS = {
  "chrome.snapshot": defineChromeEvent<"chrome.snapshot", "chromeSnapshot", ChromeSnapshot>(
    CHROME_BRIDGE_TOPICS.snapshot,
    "chromeSnapshot",
    { audience: "both", windowScoped: true, surfaceScoped: true },
  ),
  "chrome.presenceEvent": defineChromeEvent<
    "chrome.presenceEvent",
    "chromePresenceEvent",
    ChromePresenceEventPayload
  >(
    CHROME_BRIDGE_TOPICS.presenceEvent,
    "chromePresenceEvent",
    { audience: "detached", windowScoped: true, surfaceScoped: true },
  ),
  "chrome.command": defineChromeEvent<
    "chrome.command",
    "chromeCommand",
    ChromeCommandEventPayload
  >(
    CHROME_BRIDGE_TOPICS.command,
    "chromeCommand",
    { audience: "detached", windowScoped: true, surfaceScoped: true },
  ),
} as const;

export const CHROME_BRIDGE_ACTIONS_BY_NAME: ReadonlyMap<ChromeBridgeActionName, ChromeBridgeActionSpec> = new Map(
  CHROME_BRIDGE_ACTION_LIST.map((spec) => [spec.name, spec]),
);

/** Narrowed allowlist of chrome actions permitted from `fleet-desktop://app/browser-window.html`. */
export const DETACHED_WINDOW_CHROME_ACTIONS: ReadonlySet<ChromeBridgeActionName> = new Set(
  CHROME_BRIDGE_ACTION_LIST.filter((spec) => spec.detachedAllowed).map((spec) => spec.name),
);

/** Look up and validate an incoming bridge action call by wire name. */
export function validateChromeBridgeCall(
  name: string,
  rawArgs: unknown,
): { readonly spec: ChromeBridgeActionSpec; readonly args: unknown } | null {
  const spec = CHROME_BRIDGE_ACTIONS_BY_NAME.get(name as ChromeBridgeActionName);
  if (!spec) return null;
  const args = spec.validate(rawArgs);
  if (args === null) return null;
  return { spec, args };
}
