/**
 * `companion` 도메인 브리지 동작·푸시 주제 목록과 순수 인자 검증.
 *
 * - Node·DOM·Electron을 가져오지 않는다.
 * - `companion-overlay`(3D 캐릭터 오버레이)와 `companion-chat`(별도 대화 창) 문서는
 *   최소 권한 역할(`allowedRoles`·`audience`)로 잠긴다.
 * - 사령관 목록·대화 전송은 기존 `/s/<homeConnectionId>/api/v1/commodore/...` 중계 경로를 그대로 쓰며,
 *   서버 출처·호스트·포트·쿠키·토큰은 절대 이 DTO에 싣지 않는다.
 */

import {
  areWorldCommodoreGiftsEqual,
  isCompanionAppearanceInvalidationKind,
  isWorldAdmiralHat,
  parseWorldCommodoreGiftsJson,
  sanitizeWorldCommodoreGifts,
  WORLD_COMMODORE_GIFTS_STORAGE_KEY,
  type CompanionAppearanceInvalidationKind,
  type WorldAdmiralHat,
  type WorldCommodoreGifts,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import {
  isAllowedExternalUrl,
  type BridgeActionSpec,
  type BridgeEventSpec,
  type BridgeOpenExternalResult,
} from "./shell.js";

export {
  areWorldCommodoreGiftsEqual,
  isCompanionAppearanceInvalidationKind,
  isWorldAdmiralHat,
  parseWorldCommodoreGiftsJson,
  sanitizeWorldCommodoreGifts,
  WORLD_COMMODORE_GIFTS_STORAGE_KEY,
  type CompanionAppearanceInvalidationKind,
  type WorldAdmiralHat,
  type WorldCommodoreGifts,
};

export interface CompanionWorkArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scaleFactor: number;
}

/** 오버레이 뷰포트(주 디스플레이 `workArea` 좌상단 원점) 기준 DIP 좌표. */
export interface CompanionAnchor {
  readonly x: number;
  readonly y: number;
}

export type CompanionSnapEdge = "left" | "right" | "top" | "bottom";

/** 작업 영역 대비 정규화(0..1)된 사령관 드래그/스냅 위치 영속 레코드. */
export interface CompanionSavedActorPosition {
  readonly xRatio: number;
  readonly yRatio: number;
  readonly snappedEdge: CompanionSnapEdge | null;
}

export interface CompanionSaveActorPositionInput extends CompanionSavedActorPosition {
  readonly commodoreId: string;
}

/**
 * macOS 비활성 오버레이(`focusable: false`, `setIgnoreMouseEvents(true, { forward: true })`)에
 * 전달하는 오버레이 로컬 DIP 포인터 위치. 오버레이 영역 밖이거나 대화 창에 가려지면 `inside: false`다.
 */
export type CompanionOverlayPointerState =
  | { readonly inside: true; readonly x: number; readonly y: number }
  | { readonly inside: false };

export const DEFAULT_COMPANION_SHORTCUT_ACCELERATOR = "Alt+Shift+M";

export type CompanionShortcutStatus = "registered" | "conflict" | "disabled";

export interface CompanionShortcutState {
  readonly enabled: boolean;
  readonly accelerator: string;
  readonly status: CompanionShortcutStatus;
}

export interface CompanionSetShortcutInput {
  readonly enabled?: boolean;
  readonly accelerator?: string;
}

export interface CompanionStateSnapshot {
  readonly enabled: boolean;
  readonly overlayVisible: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly chatOpen: boolean;
  readonly selectedCommodoreId: string | null;
  readonly shortcut?: CompanionShortcutState;
}

export interface CompanionChatTarget {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly connectionId: string | null;
  readonly anchor: CompanionAnchor | null;
  readonly displayLabel: string | null;
}

export interface CompanionSelectCommodoreInput {
  readonly commodoreId: string;
  readonly anchor?: CompanionAnchor;
  readonly displayLabel?: string;
}

export interface CompanionOpenMainWindowInput {
  readonly commodoreId?: string;
  readonly objectiveId?: string;
}

/** 투명 오버레이 문서(`fleet-desktop://app/companion-overlay.html`) 전용 최소 부트스트랩. */
export interface CompanionOverlayBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "companion-overlay";
  readonly platform: "darwin" | "win32" | "unknown";
  readonly locale: string;
  readonly theme: "dark" | "light";
  readonly enabled: boolean;
  readonly overlayVisible: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly workArea: CompanionWorkArea;
  readonly chatOpen: boolean;
  readonly selectedCommodoreId: string | null;
  /** 홈 서버 스코프 사령관 선물 모자 선호(읽기 전용, 전역 storage dump 금지). */
  readonly commodoreGifts: WorldCommodoreGifts;
  /** 사령관별 저장된 드래그/스냅 위치(정규화 비율 0..1). */
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>>;
}

/** 별도 컴패니언 대화 창 문서(`fleet-desktop://app/companion-chat.html`) 전용 최소 부트스트랩. */
export interface CompanionChatBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "companion-chat";
  readonly platform: "darwin" | "win32" | "unknown";
  readonly locale: string;
  readonly theme: "dark" | "light";
  readonly enabled: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly anchor: CompanionAnchor | null;
  readonly displayLabel: string | null;
}

export const COMPANION_COMMODORE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;
export const COMPANION_OBJECTIVE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;
const COMPANION_SHORTCUT_MODIFIERS = new Set([
  "Command",
  "Cmd",
  "Control",
  "Ctrl",
  "CommandOrControl",
  "CmdOrCtrl",
  "Alt",
  "Option",
  "AltGr",
  "Shift",
  "Super",
  "Meta",
]);
const COMPANION_SHORTCUT_KEY_PATTERN = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Tab|Enter|Return|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Plus|Minus|Period|Comma|Slash|Backslash|BracketLeft|BracketRight|Semicolon|Quote|Backquote)$/u;
const MAX_DISPLAY_LABEL_LENGTH = 120;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;
const MIN_ANCHOR_COORD = -16_384;
const MAX_ANCHOR_COORD = 32_768;

export function isValidCompanionObjectiveId(value: unknown): value is string {
  return typeof value === "string"
    && value !== "."
    && value !== ".."
    && COMPANION_OBJECTIVE_ID_PATTERN.test(value);
}

export function isValidCompanionShortcutAccelerator(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64 || CONTROL_CHAR_PATTERN.test(trimmed)) return false;
  const parts = trimmed.split("+");
  if (parts.length < 2 || parts.length > 4) return false;
  const key = parts[parts.length - 1]!;
  if (!COMPANION_SHORTCUT_KEY_PATTERN.test(key)) return false;
  const seen = new Set<string>();
  for (let i = 0; i < parts.length - 1; i += 1) {
    const mod = parts[i]!;
    if (!COMPANION_SHORTCUT_MODIFIERS.has(mod) || seen.has(mod)) return false;
    seen.add(mod);
  }
  return true;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateEmptyObject(raw: unknown): Record<string, never> | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  return Object.keys(raw).length === 0 ? {} : null;
}

export function isValidCompanionCommodoreId(value: unknown): value is string {
  return typeof value === "string"
    && value !== "."
    && value !== ".."
    && COMPANION_COMMODORE_ID_PATTERN.test(value);
}

function validateSetEnabledArgs(raw: unknown): { readonly enabled: boolean } | null {
  if (!isPlainRecord(raw) || typeof raw.enabled !== "boolean") return null;
  return { enabled: raw.enabled };
}

function validateSetPointerPassthroughArgs(raw: unknown): { readonly passthrough: boolean } | null {
  if (!isPlainRecord(raw) || typeof raw.passthrough !== "boolean") return null;
  return { passthrough: raw.passthrough };
}

function validateAnchor(raw: unknown): CompanionAnchor | null {
  if (!isPlainRecord(raw)) return null;
  const { x, y } = raw;
  if (
    typeof x !== "number"
    || typeof y !== "number"
    || !Number.isFinite(x)
    || !Number.isFinite(y)
    || x < MIN_ANCHOR_COORD
    || x > MAX_ANCHOR_COORD
    || y < MIN_ANCHOR_COORD
    || y > MAX_ANCHOR_COORD
  ) {
    return null;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

function validateSelectCommodoreArgs(raw: unknown): CompanionSelectCommodoreInput | null {
  if (!isPlainRecord(raw)) return null;
  if (!isValidCompanionCommodoreId(raw.commodoreId)) return null;
  let anchor: CompanionAnchor | undefined;
  if (raw.anchor !== undefined) {
    const validated = validateAnchor(raw.anchor);
    if (!validated) return null;
    anchor = validated;
  }
  if (raw.displayLabel !== undefined) {
    if (typeof raw.displayLabel !== "string" || CONTROL_CHAR_PATTERN.test(raw.displayLabel)) {
      return null;
    }
    const trimmed = raw.displayLabel.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_DISPLAY_LABEL_LENGTH) {
      return null;
    }
    return {
      commodoreId: raw.commodoreId,
      ...(anchor ? { anchor } : {}),
      displayLabel: trimmed,
    };
  }
  return {
    commodoreId: raw.commodoreId,
    ...(anchor ? { anchor } : {}),
  };
}

export function isValidCompanionSnapEdge(value: unknown): value is CompanionSnapEdge {
  return value === "left" || value === "right" || value === "top" || value === "bottom";
}

function validateSaveActorPositionArgs(raw: unknown): CompanionSaveActorPositionInput | null {
  if (!isPlainRecord(raw)) return null;
  if (!isValidCompanionCommodoreId(raw.commodoreId)) return null;
  const { xRatio, yRatio, snappedEdge } = raw;
  if (
    typeof xRatio !== "number"
    || typeof yRatio !== "number"
    || !Number.isFinite(xRatio)
    || !Number.isFinite(yRatio)
  ) {
    return null;
  }
  if (snappedEdge !== null && !isValidCompanionSnapEdge(snappedEdge)) {
    return null;
  }
  return {
    commodoreId: raw.commodoreId,
    xRatio: Math.min(1, Math.max(0, xRatio)),
    yRatio: Math.min(1, Math.max(0, yRatio)),
    snappedEdge,
  };
}

function validateCompanionOpenExternalArgs(raw: unknown): { readonly url: string } | null {
  if (!isPlainRecord(raw) || typeof raw.url !== "string") return null;
  if (!isAllowedExternalUrl(raw.url)) return null;
  return { url: raw.url };
}

function validateSetShortcutArgs(raw: unknown): CompanionSetShortcutInput | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0 || keys.length > 2) return null;
  let enabled: boolean | undefined;
  let accelerator: string | undefined;
  for (const key of keys) {
    if (key === "enabled") {
      if (typeof raw.enabled !== "boolean") return null;
      enabled = raw.enabled;
    } else if (key === "accelerator") {
      if (!isValidCompanionShortcutAccelerator(raw.accelerator)) return null;
      accelerator = raw.accelerator.trim();
    } else {
      return null;
    }
  }
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(accelerator !== undefined ? { accelerator } : {}),
  };
}

function validateOpenMainWindowArgs(raw: unknown): CompanionOpenMainWindowInput | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0) return {};
  let commodoreId: string | undefined;
  let objectiveId: string | undefined;
  for (const key of keys) {
    if (key === "commodoreId") {
      if (raw.commodoreId === undefined) continue;
      if (!isValidCompanionCommodoreId(raw.commodoreId)) return null;
      commodoreId = raw.commodoreId;
    } else if (key === "objectiveId") {
      if (raw.objectiveId === undefined) continue;
      if (!isValidCompanionObjectiveId(raw.objectiveId)) return null;
      objectiveId = raw.objectiveId;
    } else {
      return null;
    }
  }
  return {
    ...(commodoreId !== undefined ? { commodoreId } : {}),
    ...(objectiveId !== undefined ? { objectiveId } : {}),
  };
}

function defineCompanionAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

export const COMPANION_BRIDGE_ACTIONS = {
  getState: defineCompanionAction<"companion.getState", Record<string, never>, CompanionStateSnapshot>({
    name: "companion.getState",
    budget: { capacity: 20, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay", "companion-chat"],
    validate: validateEmptyObject,
  }),
  enter: defineCompanionAction<"companion.enter", Record<string, never>, { readonly ok: true }>({
    name: "companion.enter",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateEmptyObject,
  }),
  setEnabled: defineCompanionAction<"companion.setEnabled", { readonly enabled: boolean }, CompanionStateSnapshot>({
    name: "companion.setEnabled",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateSetEnabledArgs,
  }),
  setPointerPassthrough: defineCompanionAction<
    "companion.setPointerPassthrough",
    { readonly passthrough: boolean },
    { readonly ok: true }
  >({
    name: "companion.setPointerPassthrough",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSetPointerPassthroughArgs,
  }),
  selectCommodore: defineCompanionAction<
    "companion.selectCommodore",
    CompanionSelectCommodoreInput,
    { readonly ok: true }
  >({
    name: "companion.selectCommodore",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay", "companion-chat", "main"],
    validate: validateSelectCommodoreArgs,
  }),
  closeChat: defineCompanionAction<"companion.closeChat", Record<string, never>, { readonly ok: true }>({
    name: "companion.closeChat",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["companion-chat", "companion-overlay", "main"],
    validate: validateEmptyObject,
  }),
  openMainWindow: defineCompanionAction<
    "companion.openMainWindow",
    CompanionOpenMainWindowInput,
    { readonly ok: true }
  >({
    name: "companion.openMainWindow",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay", "companion-chat", "main"],
    validate: validateOpenMainWindowArgs,
  }),
  openExternal: defineCompanionAction<
    "companion.openExternal",
    { readonly url: string },
    BridgeOpenExternalResult
  >({
    name: "companion.openExternal",
    budget: { capacity: 5, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-chat"],
    validate: validateCompanionOpenExternalArgs,
  }),
  saveActorPosition: defineCompanionAction<
    "companion.saveActorPosition",
    CompanionSaveActorPositionInput,
    { readonly ok: true }
  >({
    name: "companion.saveActorPosition",
    budget: { capacity: 30, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSaveActorPositionArgs,
  }),
  setShortcut: defineCompanionAction<
    "companion.setShortcut",
    CompanionSetShortcutInput,
    CompanionStateSnapshot
  >({
    name: "companion.setShortcut",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateSetShortcutArgs,
  }),
  summonChat: defineCompanionAction<"companion.summonChat", Record<string, never>, { readonly ok: true }>({
    name: "companion.summonChat",
    budget: { capacity: 10, refillPerSecond: 3 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateEmptyObject,
  }),
} as const;

export const COMPANION_BRIDGE_EVENTS = {
  "companion.stateChanged": {
    topic: "companion.stateChanged",
    subscribeMethod: "companionStateChanged",
    audience: ["main", "companion-overlay", "companion-chat"],
  } as BridgeEventSpec<"companion.stateChanged", "companionStateChanged", CompanionStateSnapshot>,
  "companion.displayChanged": {
    topic: "companion.displayChanged",
    subscribeMethod: "companionDisplayChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.displayChanged",
    "companionDisplayChanged",
    { readonly workArea: CompanionWorkArea }
  >,
  "companion.chatTargetChanged": {
    topic: "companion.chatTargetChanged",
    subscribeMethod: "companionChatTargetChanged",
    audience: ["companion-overlay", "companion-chat"],
  } as BridgeEventSpec<"companion.chatTargetChanged", "companionChatTargetChanged", CompanionChatTarget>,
  "companion.themeChanged": {
    topic: "companion.themeChanged",
    subscribeMethod: "companionThemeChanged",
    audience: ["companion-overlay", "companion-chat"],
  } as BridgeEventSpec<"companion.themeChanged", "companionThemeChanged", { readonly theme: "dark" | "light" }>,
  "companion.localeChanged": {
    topic: "companion.localeChanged",
    subscribeMethod: "companionLocaleChanged",
    audience: ["companion-overlay", "companion-chat"],
  } as BridgeEventSpec<"companion.localeChanged", "companionLocaleChanged", { readonly locale: string }>,
  "companion.commodoreGiftsChanged": {
    topic: "companion.commodoreGiftsChanged",
    subscribeMethod: "companionCommodoreGiftsChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.commodoreGiftsChanged",
    "companionCommodoreGiftsChanged",
    { readonly commodoreGifts: WorldCommodoreGifts }
  >,
  "companion.appearanceInvalidated": {
    topic: "companion.appearanceInvalidated",
    subscribeMethod: "companionAppearanceInvalidated",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.appearanceInvalidated",
    "companionAppearanceInvalidated",
    { readonly kind: CompanionAppearanceInvalidationKind }
  >,
  "companion.pointerChanged": {
    topic: "companion.pointerChanged",
    subscribeMethod: "companionPointerChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.pointerChanged",
    "companionPointerChanged",
    CompanionOverlayPointerState
  >,
  "companion.focusCommodore": {
    topic: "companion.focusCommodore",
    subscribeMethod: "companionFocusCommodore",
    audience: ["main"],
  } as BridgeEventSpec<
    "companion.focusCommodore",
    "companionFocusCommodore",
    { readonly commodoreId?: string; readonly objectiveId?: string }
  >,
  "companion.summonRequested": {
    topic: "companion.summonRequested",
    subscribeMethod: "companionSummonRequested",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.summonRequested",
    "companionSummonRequested",
    { readonly lastCommodoreId: string | null }
  >,
} as const;

/** 오버레이 문서(`companion-overlay.html`)의 `window.fleetDesktop` 축소 표면. */
export interface CompanionOverlayPreloadApi {
  readonly bootstrap: CompanionOverlayBootstrapData;
  readonly companion: {
    getState(): Promise<CompanionStateSnapshot>;
    setPointerPassthrough(args: { readonly passthrough: boolean }): Promise<{ readonly ok: true }>;
    selectCommodore(args: CompanionSelectCommodoreInput): Promise<{ readonly ok: true }>;
    closeChat(): Promise<{ readonly ok: true }>;
    openMainWindow(args?: CompanionOpenMainWindowInput): Promise<{ readonly ok: true }>;
    saveActorPosition(args: CompanionSaveActorPositionInput): Promise<{ readonly ok: true }>;
  };
  readonly on: {
    companionStateChanged(listener: (payload: CompanionStateSnapshot) => void): () => void;
    companionDisplayChanged(listener: (payload: { readonly workArea: CompanionWorkArea }) => void): () => void;
    companionChatTargetChanged(listener: (payload: CompanionChatTarget) => void): () => void;
    companionThemeChanged(listener: (payload: { readonly theme: "dark" | "light" }) => void): () => void;
    companionLocaleChanged(listener: (payload: { readonly locale: string }) => void): () => void;
    companionCommodoreGiftsChanged(listener: (payload: { readonly commodoreGifts: WorldCommodoreGifts }) => void): () => void;
    companionAppearanceInvalidated(listener: (payload: { readonly kind: CompanionAppearanceInvalidationKind }) => void): () => void;
    companionPointerChanged(listener: (payload: CompanionOverlayPointerState) => void): () => void;
    companionSummonRequested(listener: (payload: { readonly lastCommodoreId: string | null }) => void): () => void;
  };
}

/** 별도 대화 창 문서(`companion-chat.html`)의 `window.fleetDesktop` 축소 표면. */
export interface CompanionChatPreloadApi {
  readonly bootstrap: CompanionChatBootstrapData;
  readonly companion: {
    getState(): Promise<CompanionStateSnapshot>;
    selectCommodore(args: CompanionSelectCommodoreInput): Promise<{ readonly ok: true }>;
    closeChat(): Promise<{ readonly ok: true }>;
    openMainWindow(args?: CompanionOpenMainWindowInput): Promise<{ readonly ok: true }>;
    openExternal(args: { readonly url: string }): Promise<BridgeOpenExternalResult>;
  };
  readonly on: {
    companionStateChanged(listener: (payload: CompanionStateSnapshot) => void): () => void;
    companionChatTargetChanged(listener: (payload: CompanionChatTarget) => void): () => void;
    companionThemeChanged(listener: (payload: { readonly theme: "dark" | "light" }) => void): () => void;
    companionLocaleChanged(listener: (payload: { readonly locale: string }) => void): () => void;
  };
}
