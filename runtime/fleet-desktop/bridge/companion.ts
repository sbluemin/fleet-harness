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

import { isValidConnectionId } from "./connections.js";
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

export type CompanionMotionMode = "calm" | "lively" | "still";

export type CompanionRoamRange = "edge-band" | "free" | "pinned";

export type CompanionChatOpenMode = "chat" | "ask" | "approvals" | "objectives" | "queue" | "taskforce";

export interface CompanionDisplayDescriptor {
  readonly id: number;
  readonly label: string;
  readonly active: boolean;
}

export interface CompanionBehaviorPreferences {
  readonly motionMode: CompanionMotionMode;
  readonly roamRange: CompanionRoamRange;
  readonly interactionsEnabled: boolean;
  readonly cursorYieldEnabled: boolean;
  readonly bottomSafeMarginEnabled: boolean;
  readonly remoteIndicatorEnabled: boolean;
  readonly hideOnFullScreen: boolean;
  readonly stillOnBattery: boolean;
  readonly taskforceNotifyEnabled: boolean;
  readonly commandReactionsEnabled: boolean;
}

export type CompanionBehaviorPreferencesPatch = Partial<CompanionBehaviorPreferences>;

export const DEFAULT_COMPANION_BEHAVIOR_PREFERENCES: CompanionBehaviorPreferences = {
  motionMode: "calm",
  roamRange: "edge-band",
  interactionsEnabled: true,
  cursorYieldEnabled: false,
  bottomSafeMarginEnabled: false,
  remoteIndicatorEnabled: true,
  hideOnFullScreen: false,
  stillOnBattery: false,
  taskforceNotifyEnabled: false,
  commandReactionsEnabled: true,
};

export interface CompanionMarkTaskforceSeenInput {
  readonly connectionId?: string;
  readonly taskforceId: string;
  readonly seenSeq?: number;
}

/** 작업 영역 대비 정규화(0..1)된 사령관 드래그/스냅 위치 영속 레코드. */
export interface CompanionSavedActorPosition {
  readonly xRatio: number;
  readonly yRatio: number;
  readonly snappedEdge: CompanionSnapEdge | null;
  readonly pinned?: boolean;
}

export type CompanionConnectionKind = "home" | "remote" | "wsl";

/**
 * 호스트(`ownScreenRegistry`)가 컴패니언 문서에 노출하는 최소 허용 연결 정보.
 * 서버 출처·호스트·포트·인증서 지문·쿠키·토큰은 절대 싣지 않는다.
 */
export interface CompanionConnectionDescriptor {
  readonly id: string;
  readonly kind: CompanionConnectionKind;
  readonly label: string;
}

export interface CompanionSaveActorPositionInput extends CompanionSavedActorPosition {
  readonly commodoreId: string;
  readonly connectionId?: string;
}

/**
 * macOS 비활성 오버레이(`focusable: false`, `setIgnoreMouseEvents(true, { forward: true })`)에
 * 전달하는 오버레이 로컬 DIP 포인터 위치. 오버레이 영역 밖이거나 대화 창에 가려지면 `inside: false`다.
 */
export type CompanionOverlayPointerState =
  | { readonly inside: true; readonly x: number; readonly y: number }
  | { readonly inside: false };

export const DEFAULT_COMPANION_SHORTCUT_ACCELERATOR = "Alt+Shift+M";
export const DEFAULT_COMPANION_QUEUE_SHORTCUT_ACCELERATOR = "Alt+Shift+A";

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
  readonly snoozed?: boolean;
  readonly paused?: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[];
  readonly displays?: readonly CompanionDisplayDescriptor[];
  readonly chatOpen: boolean;
  readonly selectedCommodoreId: string | null;
  readonly selectedConnectionId?: string | null;
  readonly shortcut?: CompanionShortcutState;
  readonly preferences?: CompanionBehaviorPreferences;
  readonly batteryStillActive?: boolean;
}

export interface CompanionChatTarget {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly connectionId: string | null;
  readonly anchor: CompanionAnchor | null;
  readonly displayLabel: string | null;
  readonly openAsk?: boolean;
  readonly openMode?: CompanionChatOpenMode;
}

export interface CompanionSelectCommodoreInput {
  readonly commodoreId: string;
  readonly connectionId?: string;
  readonly anchor?: CompanionAnchor;
  readonly nearbyAnchors?: readonly CompanionAnchor[];
  readonly displayLabel?: string;
  readonly openAsk?: boolean;
  readonly openMode?: CompanionChatOpenMode;
}

/** 메인 창에서 사령관·목표 대신 세울 화면. 지금은 모델 페이지뿐이다(`section`은 그 탭). */
export type CompanionMainWindowSurface = "models";
export type CompanionModelsSection = "pool" | "providers";

export interface CompanionOpenMainWindowInput {
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
  /** 주면 메인 창이 그 화면을 연다 — 컴패니언 「설정」 카드의 「모델에서 담기」가 모델 페이지를 연다. */
  readonly surface?: CompanionMainWindowSurface;
  /** `surface`가 있을 때만 받는 그 화면의 탭. */
  readonly section?: CompanionModelsSection;
}

/** `companion.focusCommodore` 페이로드 — 메인 창이 열면서 고를 서버·사령관·목표, 또는 세울 화면. */
export interface CompanionFocusTarget {
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
  readonly surface?: CompanionMainWindowSurface;
  readonly section?: CompanionModelsSection;
}

export type CompanionLayoutCommand = "gather-to-edge" | "reset-positions";

/** 투명 오버레이 문서(`fleet-desktop://app/companion-overlay.html`) 전용 최소 부트스트랩. */
export interface CompanionOverlayBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "companion-overlay";
  readonly platform: "darwin" | "win32" | "unknown";
  readonly locale: string;
  readonly theme: "dark" | "light";
  readonly enabled: boolean;
  readonly overlayVisible: boolean;
  readonly snoozed?: boolean;
  readonly paused?: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[];
  readonly displays?: readonly CompanionDisplayDescriptor[];
  readonly workArea: CompanionWorkArea;
  readonly chatOpen: boolean;
  readonly selectedCommodoreId: string | null;
  readonly selectedConnectionId?: string | null;
  /** 홈 서버 스코프 사령관 선물 모자 선호(읽기 전용, 전역 storage dump 금지). */
  readonly commodoreGifts: WorldCommodoreGifts;
  /** 사령관별 저장된 드래그/스냅 위치(정규화 비율 0..1). */
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>>;
  /** 우클릭/트레이 활동성·이동 범위·상호작용·비켜주기 영속 선호. */
  readonly preferences?: CompanionBehaviorPreferences;
  /** 배터리 절전(`stillOnBattery`)으로 현재 가만히 모드가 강제 중인지 여부. */
  readonly batteryStillActive?: boolean;
  /** 영속 저장된 단체방별 읽음 시퀀스(`${connectionId}::${taskforceId}` -> seq). */
  readonly seenTaskforceSeq?: Readonly<Record<string, number>>;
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
  readonly connections?: readonly CompanionConnectionDescriptor[];
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly connectionId?: string | null;
  readonly anchor: CompanionAnchor | null;
  readonly displayLabel: string | null;
  readonly openAsk?: boolean;
  readonly openMode?: CompanionChatOpenMode;
  /** 영속 저장된 단체방별 읽음 시퀀스(`${connectionId}::${taskforceId}` -> seq). */
  readonly seenTaskforceSeq?: Readonly<Record<string, number>>;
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

export const COMPANION_ACTOR_KEY_SEPARATOR = "::";

export function isValidCompanionCommodoreId(value: unknown): value is string {
  return typeof value === "string"
    && value !== "."
    && value !== ".."
    && COMPANION_COMMODORE_ID_PATTERN.test(value);
}

/**
 * 영속 `actorPositions` 키 검증:
 * - 기존 홈 서버 하위호환용 bare `commodoreId`
 * - 다중 서버용 `${connectionId}::${commodoreId}` 복합 키
 */
export function isValidCompanionActorPositionKey(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const sep = value.indexOf(COMPANION_ACTOR_KEY_SEPARATOR);
  if (sep === -1) return isValidCompanionCommodoreId(value);
  const connectionId = value.slice(0, sep);
  const commodoreId = value.slice(sep + COMPANION_ACTOR_KEY_SEPARATOR.length);
  return isValidConnectionId(connectionId) && isValidCompanionCommodoreId(commodoreId);
}

export function formatCompanionActorPositionKey(
  connectionId: string | null | undefined,
  commodoreId: string,
  homeConnectionId: string | null | undefined,
): string {
  if (!connectionId || (homeConnectionId && connectionId === homeConnectionId)) {
    return commodoreId;
  }
  return `${connectionId}${COMPANION_ACTOR_KEY_SEPARATOR}${commodoreId}`;
}

export function formatCompanionTaskforceSeenKey(
  connectionId: string | null | undefined,
  taskforceId: string,
): string {
  const conn = typeof connectionId === "string" ? connectionId.trim() : "";
  return `${conn}${COMPANION_ACTOR_KEY_SEPARATOR}${taskforceId.trim()}`;
}

export function isValidCompanionTaskforceSeenKey(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const sep = value.indexOf(COMPANION_ACTOR_KEY_SEPARATOR);
  if (sep === -1) return false;
  const connectionId = value.slice(0, sep);
  const taskforceId = value.slice(sep + COMPANION_ACTOR_KEY_SEPARATOR.length);
  if (connectionId.length > 0 && !isValidConnectionId(connectionId)) return false;
  return isValidCompanionCommodoreId(taskforceId);
}

export function sanitizeCompanionConnectionLabel(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/gu, "").trim();
  if (cleaned.length === 0) return fallback;
  return cleaned.length > MAX_DISPLAY_LABEL_LENGTH ? cleaned.slice(0, MAX_DISPLAY_LABEL_LENGTH) : cleaned;
}

function validateSetEnabledArgs(raw: unknown): { readonly enabled: boolean } | null {
  if (!isPlainRecord(raw) || typeof raw.enabled !== "boolean") return null;
  return { enabled: raw.enabled };
}

function validateSetSnoozedArgs(raw: unknown): { readonly snoozed: boolean } | null {
  if (!isPlainRecord(raw) || typeof raw.snoozed !== "boolean") return null;
  return { snoozed: raw.snoozed };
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

const MAX_NEARBY_ANCHORS = 32;

function validateSelectCommodoreArgs(raw: unknown): CompanionSelectCommodoreInput | null {
  if (!isPlainRecord(raw)) return null;
  if (!isValidCompanionCommodoreId(raw.commodoreId)) return null;
  let connectionId: string | undefined;
  if (raw.connectionId !== undefined) {
    if (!isValidConnectionId(raw.connectionId)) return null;
    connectionId = raw.connectionId;
  }
  let anchor: CompanionAnchor | undefined;
  if (raw.anchor !== undefined) {
    const validated = validateAnchor(raw.anchor);
    if (!validated) return null;
    anchor = validated;
  }
  let nearbyAnchors: CompanionAnchor[] | undefined;
  if (raw.nearbyAnchors !== undefined) {
    if (!Array.isArray(raw.nearbyAnchors) || raw.nearbyAnchors.length > MAX_NEARBY_ANCHORS) return null;
    const list: CompanionAnchor[] = [];
    for (const entry of raw.nearbyAnchors) {
      const validated = validateAnchor(entry);
      if (!validated) return null;
      list.push(validated);
    }
    nearbyAnchors = list;
  }
  let openAsk: boolean | undefined;
  if (raw.openAsk !== undefined) {
    if (typeof raw.openAsk !== "boolean") return null;
    openAsk = raw.openAsk;
  }
  let openMode: CompanionChatOpenMode | undefined;
  if (raw.openMode !== undefined) {
    if (!isValidCompanionChatOpenMode(raw.openMode)) return null;
    openMode = raw.openMode;
  }
  let displayLabel: string | undefined;
  if (raw.displayLabel !== undefined) {
    if (typeof raw.displayLabel !== "string" || CONTROL_CHAR_PATTERN.test(raw.displayLabel)) {
      return null;
    }
    const trimmed = raw.displayLabel.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_DISPLAY_LABEL_LENGTH) {
      return null;
    }
    displayLabel = trimmed;
  }
  return {
    commodoreId: raw.commodoreId,
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(anchor ? { anchor } : {}),
    ...(nearbyAnchors ? { nearbyAnchors } : {}),
    ...(displayLabel !== undefined ? { displayLabel } : {}),
    ...(openAsk !== undefined ? { openAsk } : {}),
    ...(openMode !== undefined ? { openMode } : {}),
  };
}

export function isValidCompanionSnapEdge(value: unknown): value is CompanionSnapEdge {
  return value === "left" || value === "right" || value === "top" || value === "bottom";
}

export function isValidCompanionMotionMode(value: unknown): value is CompanionMotionMode {
  return value === "calm" || value === "lively" || value === "still";
}

export function isValidCompanionRoamRange(value: unknown): value is CompanionRoamRange {
  return value === "edge-band" || value === "free" || value === "pinned";
}

export function isValidCompanionChatOpenMode(value: unknown): value is CompanionChatOpenMode {
  return value === "chat"
    || value === "ask"
    || value === "approvals"
    || value === "objectives"
    || value === "queue"
    || value === "taskforce";
}

export function normalizeCompanionBehaviorPreferences(
  raw: unknown,
  fallback: CompanionBehaviorPreferences = DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
): CompanionBehaviorPreferences {
  if (!isPlainRecord(raw)) return { ...fallback };
  return {
    motionMode: isValidCompanionMotionMode(raw.motionMode) ? raw.motionMode : fallback.motionMode,
    roamRange: isValidCompanionRoamRange(raw.roamRange) ? raw.roamRange : fallback.roamRange,
    interactionsEnabled: typeof raw.interactionsEnabled === "boolean" ? raw.interactionsEnabled : fallback.interactionsEnabled,
    cursorYieldEnabled: typeof raw.cursorYieldEnabled === "boolean" ? raw.cursorYieldEnabled : fallback.cursorYieldEnabled,
    bottomSafeMarginEnabled: typeof raw.bottomSafeMarginEnabled === "boolean" ? raw.bottomSafeMarginEnabled : fallback.bottomSafeMarginEnabled,
    remoteIndicatorEnabled: typeof raw.remoteIndicatorEnabled === "boolean" ? raw.remoteIndicatorEnabled : fallback.remoteIndicatorEnabled,
    hideOnFullScreen: typeof raw.hideOnFullScreen === "boolean" ? raw.hideOnFullScreen : fallback.hideOnFullScreen,
    stillOnBattery: typeof raw.stillOnBattery === "boolean" ? raw.stillOnBattery : fallback.stillOnBattery,
    taskforceNotifyEnabled: typeof raw.taskforceNotifyEnabled === "boolean" ? raw.taskforceNotifyEnabled : fallback.taskforceNotifyEnabled,
    commandReactionsEnabled: typeof raw.commandReactionsEnabled === "boolean" ? raw.commandReactionsEnabled : fallback.commandReactionsEnabled,
  };
}

function validateSetPreferencesArgs(raw: unknown): CompanionBehaviorPreferencesPatch | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0 || keys.length > 10) return null;
  const patch: {
    motionMode?: CompanionMotionMode;
    roamRange?: CompanionRoamRange;
    interactionsEnabled?: boolean;
    cursorYieldEnabled?: boolean;
    bottomSafeMarginEnabled?: boolean;
    remoteIndicatorEnabled?: boolean;
    hideOnFullScreen?: boolean;
    stillOnBattery?: boolean;
    taskforceNotifyEnabled?: boolean;
    commandReactionsEnabled?: boolean;
  } = {};
  for (const key of keys) {
    if (key === "motionMode") {
      if (!isValidCompanionMotionMode(raw.motionMode)) return null;
      patch.motionMode = raw.motionMode;
    } else if (key === "roamRange") {
      if (!isValidCompanionRoamRange(raw.roamRange)) return null;
      patch.roamRange = raw.roamRange;
    } else if (key === "interactionsEnabled") {
      if (typeof raw.interactionsEnabled !== "boolean") return null;
      patch.interactionsEnabled = raw.interactionsEnabled;
    } else if (key === "cursorYieldEnabled") {
      if (typeof raw.cursorYieldEnabled !== "boolean") return null;
      patch.cursorYieldEnabled = raw.cursorYieldEnabled;
    } else if (key === "bottomSafeMarginEnabled") {
      if (typeof raw.bottomSafeMarginEnabled !== "boolean") return null;
      patch.bottomSafeMarginEnabled = raw.bottomSafeMarginEnabled;
    } else if (key === "remoteIndicatorEnabled") {
      if (typeof raw.remoteIndicatorEnabled !== "boolean") return null;
      patch.remoteIndicatorEnabled = raw.remoteIndicatorEnabled;
    } else if (key === "hideOnFullScreen") {
      if (typeof raw.hideOnFullScreen !== "boolean") return null;
      patch.hideOnFullScreen = raw.hideOnFullScreen;
    } else if (key === "stillOnBattery") {
      if (typeof raw.stillOnBattery !== "boolean") return null;
      patch.stillOnBattery = raw.stillOnBattery;
    } else if (key === "taskforceNotifyEnabled") {
      if (typeof raw.taskforceNotifyEnabled !== "boolean") return null;
      patch.taskforceNotifyEnabled = raw.taskforceNotifyEnabled;
    } else if (key === "commandReactionsEnabled") {
      if (typeof raw.commandReactionsEnabled !== "boolean") return null;
      patch.commandReactionsEnabled = raw.commandReactionsEnabled;
    } else {
      return null;
    }
  }
  return patch;
}

function validateMarkTaskforceSeenArgs(raw: unknown): CompanionMarkTaskforceSeenInput | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0 || keys.length > 3) return null;
  if (!isValidCompanionObjectiveId(raw.taskforceId)) return null;
  let connectionId: string | undefined;
  let seenSeq: number | undefined;
  for (const key of keys) {
    if (key === "taskforceId") continue;
    if (key === "connectionId") {
      if (raw.connectionId === undefined) continue;
      if (!isValidConnectionId(raw.connectionId)) return null;
      connectionId = raw.connectionId;
    } else if (key === "seenSeq") {
      if (raw.seenSeq === undefined) continue;
      if (typeof raw.seenSeq !== "number" || !Number.isSafeInteger(raw.seenSeq) || raw.seenSeq < 0) return null;
      seenSeq = raw.seenSeq;
    } else {
      return null;
    }
  }
  return {
    taskforceId: raw.taskforceId,
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(seenSeq !== undefined ? { seenSeq } : {}),
  };
}

function validateSelectDisplayArgs(raw: unknown): { readonly displayId: number } | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== "displayId") return null;
  if (typeof raw.displayId !== "number" || !Number.isSafeInteger(raw.displayId)) return null;
  return { displayId: raw.displayId };
}

function validateSaveActorPositionArgs(raw: unknown): CompanionSaveActorPositionInput | null {
  if (!isPlainRecord(raw)) return null;
  if (!isValidCompanionCommodoreId(raw.commodoreId)) return null;
  let connectionId: string | undefined;
  if (raw.connectionId !== undefined) {
    if (!isValidConnectionId(raw.connectionId)) return null;
    connectionId = raw.connectionId;
  }
  const { xRatio, yRatio, snappedEdge, pinned } = raw;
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
  if (pinned !== undefined && typeof pinned !== "boolean") {
    return null;
  }
  return {
    commodoreId: raw.commodoreId,
    ...(connectionId !== undefined ? { connectionId } : {}),
    xRatio: Math.min(1, Math.max(0, xRatio)),
    yRatio: Math.min(1, Math.max(0, yRatio)),
    snappedEdge,
    ...(pinned !== undefined ? { pinned } : {}),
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
  let connectionId: string | undefined;
  let commodoreId: string | undefined;
  let objectiveId: string | undefined;
  let surface: CompanionMainWindowSurface | undefined;
  let section: CompanionModelsSection | undefined;
  for (const key of keys) {
    if (key === "connectionId") {
      if (raw.connectionId === undefined) continue;
      if (!isValidConnectionId(raw.connectionId)) return null;
      connectionId = raw.connectionId;
    } else if (key === "commodoreId") {
      if (raw.commodoreId === undefined) continue;
      if (!isValidCompanionCommodoreId(raw.commodoreId)) return null;
      commodoreId = raw.commodoreId;
    } else if (key === "objectiveId") {
      if (raw.objectiveId === undefined) continue;
      if (!isValidCompanionObjectiveId(raw.objectiveId)) return null;
      objectiveId = raw.objectiveId;
    } else if (key === "surface") {
      if (raw.surface === undefined) continue;
      if (raw.surface !== "models") return null;
      surface = raw.surface;
    } else if (key === "section") {
      if (raw.section === undefined) continue;
      if (raw.section !== "pool" && raw.section !== "providers") return null;
      section = raw.section;
    } else {
      return null;
    }
  }
  // 탭은 화면에 딸린 값이다 — 화면 없이 온 탭은 받지 않는다.
  if (section !== undefined && surface === undefined) return null;
  return {
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(commodoreId !== undefined ? { commodoreId } : {}),
    ...(objectiveId !== undefined ? { objectiveId } : {}),
    ...(surface !== undefined ? { surface } : {}),
    ...(section !== undefined ? { section } : {}),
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
  cycleAttention: defineCompanionAction<"companion.cycleAttention", Record<string, never>, { readonly ok: true }>({
    name: "companion.cycleAttention",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["companion-chat", "companion-overlay"],
    validate: validateEmptyObject,
  }),
  setSnoozed: defineCompanionAction<"companion.setSnoozed", { readonly snoozed: boolean }, CompanionStateSnapshot>({
    name: "companion.setSnoozed",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSetSnoozedArgs,
  }),
  gatherToEdge: defineCompanionAction<"companion.gatherToEdge", Record<string, never>, { readonly ok: true }>({
    name: "companion.gatherToEdge",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateEmptyObject,
  }),
  resetPositions: defineCompanionAction<"companion.resetPositions", Record<string, never>, { readonly ok: true }>({
    name: "companion.resetPositions",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateEmptyObject,
  }),
  setPreferences: defineCompanionAction<
    "companion.setPreferences",
    CompanionBehaviorPreferencesPatch,
    CompanionStateSnapshot
  >({
    name: "companion.setPreferences",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSetPreferencesArgs,
  }),
  openAttentionQueue: defineCompanionAction<
    "companion.openAttentionQueue",
    Record<string, never>,
    { readonly ok: true }
  >({
    name: "companion.openAttentionQueue",
    budget: { capacity: 15, refillPerSecond: 4 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay", "companion-chat"],
    validate: validateEmptyObject,
  }),
  selectDisplay: defineCompanionAction<
    "companion.selectDisplay",
    { readonly displayId: number },
    { readonly ok: true }
  >({
    name: "companion.selectDisplay",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSelectDisplayArgs,
  }),
  markTaskforceSeen: defineCompanionAction<
    "companion.markTaskforceSeen",
    CompanionMarkTaskforceSeenInput,
    { readonly ok: true }
  >({
    name: "companion.markTaskforceSeen",
    budget: { capacity: 30, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["companion-chat"],
    validate: validateMarkTaskforceSeenArgs,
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
    { readonly workArea: CompanionWorkArea; readonly displays?: readonly CompanionDisplayDescriptor[] }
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
    CompanionFocusTarget
  >,
  "companion.summonRequested": {
    topic: "companion.summonRequested",
    subscribeMethod: "companionSummonRequested",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.summonRequested",
    "companionSummonRequested",
    {
      readonly lastCommodoreId: string | null;
      readonly lastConnectionId?: string | null;
      readonly cycle?: boolean;
      readonly excludeCommodoreId?: string | null;
      readonly excludeConnectionId?: string | null;
    }
  >,
  "companion.layoutCommand": {
    topic: "companion.layoutCommand",
    subscribeMethod: "companionLayoutCommand",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.layoutCommand",
    "companionLayoutCommand",
    { readonly command: CompanionLayoutCommand }
  >,
  "companion.preferencesChanged": {
    topic: "companion.preferencesChanged",
    subscribeMethod: "companionPreferencesChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.preferencesChanged",
    "companionPreferencesChanged",
    { readonly preferences: CompanionBehaviorPreferences; readonly batteryStillActive?: boolean }
  >,
  "companion.powerPaused": {
    topic: "companion.powerPaused",
    subscribeMethod: "companionPowerPaused",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.powerPaused",
    "companionPowerPaused",
    { readonly paused: boolean }
  >,
  "companion.taskforceSeen": {
    topic: "companion.taskforceSeen",
    subscribeMethod: "companionTaskforceSeen",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.taskforceSeen",
    "companionTaskforceSeen",
    CompanionMarkTaskforceSeenInput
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
    cycleAttention(): Promise<{ readonly ok: true }>;
    setSnoozed(args: { readonly snoozed: boolean }): Promise<CompanionStateSnapshot>;
    gatherToEdge(): Promise<{ readonly ok: true }>;
    resetPositions(): Promise<{ readonly ok: true }>;
    setPreferences(args: CompanionBehaviorPreferencesPatch): Promise<CompanionStateSnapshot>;
    openAttentionQueue(): Promise<{ readonly ok: true }>;
    selectDisplay(args: { readonly displayId: number }): Promise<{ readonly ok: true }>;
  };
  readonly on: {
    companionStateChanged(listener: (payload: CompanionStateSnapshot) => void): () => void;
    companionDisplayChanged(listener: (payload: { readonly workArea: CompanionWorkArea; readonly displays?: readonly CompanionDisplayDescriptor[] }) => void): () => void;
    companionChatTargetChanged(listener: (payload: CompanionChatTarget) => void): () => void;
    companionThemeChanged(listener: (payload: { readonly theme: "dark" | "light" }) => void): () => void;
    companionLocaleChanged(listener: (payload: { readonly locale: string }) => void): () => void;
    companionCommodoreGiftsChanged(listener: (payload: { readonly commodoreGifts: WorldCommodoreGifts }) => void): () => void;
    companionAppearanceInvalidated(listener: (payload: { readonly kind: CompanionAppearanceInvalidationKind }) => void): () => void;
    companionPointerChanged(listener: (payload: CompanionOverlayPointerState) => void): () => void;
    companionSummonRequested(listener: (payload: {
      readonly lastCommodoreId: string | null;
      readonly lastConnectionId?: string | null;
      readonly cycle?: boolean;
      readonly excludeCommodoreId?: string | null;
      readonly excludeConnectionId?: string | null;
    }) => void): () => void;
    companionLayoutCommand(listener: (payload: { readonly command: CompanionLayoutCommand }) => void): () => void;
    companionPreferencesChanged(listener: (payload: { readonly preferences: CompanionBehaviorPreferences; readonly batteryStillActive?: boolean }) => void): () => void;
    companionPowerPaused(listener: (payload: { readonly paused: boolean }) => void): () => void;
    companionTaskforceSeen(listener: (payload: CompanionMarkTaskforceSeenInput) => void): () => void;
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
    cycleAttention(): Promise<{ readonly ok: true }>;
    openAttentionQueue(): Promise<{ readonly ok: true }>;
    markTaskforceSeen(args: CompanionMarkTaskforceSeenInput): Promise<{ readonly ok: true }>;
  };
  readonly on: {
    companionStateChanged(listener: (payload: CompanionStateSnapshot) => void): () => void;
    companionChatTargetChanged(listener: (payload: CompanionChatTarget) => void): () => void;
    companionThemeChanged(listener: (payload: { readonly theme: "dark" | "light" }) => void): () => void;
    companionLocaleChanged(listener: (payload: { readonly locale: string }) => void): () => void;
  };
}
