/**
 * `shell` 도메인 브리지 동작·푸시 주제 목록과 순수 인자 검증.
 *
 * Node·DOM·Electron을 가져오지 않는다 — 메인 프로세스·샌드박스 preload·화면 렌더러가
 * 모두 같은 계약과 같은 바이트 계산식을 공유한다.
 * 동작 명세 모양(`{ name, validate, budget: { capacity, refillPerSecond }, detachedAllowed }`)은
 * `bridge/chrome.ts`와 동일해 메인 분배기가 어떤 도메인 표든 그대로 받는다.
 */

import type { ConsoleManagedPhase } from "@fleet-console/protocol/lifecycle/management";

export interface BridgeRateBudget {
  /** 토큰 버킷 최대 용량(순간 버스트 허용 수). */
  readonly capacity: number;
  /** 초당 토큰 보충 속도(요청/초). */
  readonly refillPerSecond: number;
}

export type BridgeDocumentRole = "main" | "detached" | "companion-overlay" | "companion-chat";

export interface BridgeActionSpec<
  TName extends string = string,
  TArgs = unknown,
  TResult = unknown,
> {
  readonly name: TName;
  readonly validate: (raw: unknown) => TArgs | null;
  readonly budget: BridgeRateBudget;
  /** 분리 브라우저 창(`detached` 역할 webContents)에서 호출을 허용할지 여부. */
  readonly detachedAllowed: boolean;
  /**
   * 허용 문서 역할 목록. 지정하면 이 목록에 포함된 역할만 호출할 수 있다.
   * 생략하면 기존 규칙(`main` 허용, `detached`는 `detachedAllowed`에 따름, 그 외 역할은 거절)을 적용한다.
   */
  readonly allowedRoles?: readonly BridgeDocumentRole[];
  /** Phantom type marker for extracting result types from the catalog. */
  readonly _result?: TResult;
}

export type BridgeActionCatalog = Readonly<Record<string, BridgeActionSpec>>;

export type BridgeEventAudience = "main" | "detached" | "both" | readonly BridgeDocumentRole[];

export interface BridgeEventSpec<
  TTopic extends string = string,
  TSubscribeMethod extends string = string,
  TPayload = unknown,
> {
  readonly topic: TTopic;
  readonly subscribeMethod: TSubscribeMethod;
  /** 이 주제를 받을 수 있는 문서 용도. 기본값은 화면 문서 전용("main"). */
  readonly audience?: BridgeEventAudience;
  /** true이면 떼어낸 창 문서는 메인이 묶은 자기 windowId와 일치할 때만 받는다. */
  readonly windowScoped?: boolean;
  /** true이면 떼어낸 창 문서는 메인이 묶은 자기 표면(connectionId, surfaceId)과 일치할 때만 받는다. */
  readonly surfaceScoped?: boolean;
  /** Phantom type marker for extracting payload types from the catalog. */
  readonly _payload?: TPayload;
}

export interface BridgeWindowState {
  readonly fullscreen: boolean;
  readonly maximized: boolean;
  readonly focused: boolean;
}

export interface BridgeInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface BridgeTitleBarCutouts {
  readonly bandHeight: number;
  readonly leading: { readonly width: number; readonly height: number } | null;
  readonly trailing: { readonly width: number; readonly height: number } | null;
}

export interface BridgeAppearanceSurfaces {
  readonly bg: string;
  readonly bgDeep: string;
  readonly surface: string;
  readonly scrim: string;
}

export interface BridgeAppearanceInput {
  readonly scheme: "light" | "dark";
  readonly background: string;
  readonly foreground: string;
  readonly surfaces?: BridgeAppearanceSurfaces;
}

export interface BridgeStorageEntry {
  readonly key: string;
  readonly value: string | null;
}

export interface BridgeStorageSetInput {
  readonly entries: readonly BridgeStorageEntry[];
}

export type BridgeStorageSetResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "quota_exceeded" | "invalid" };

export type BridgeOpenExternalResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export type BridgeManagedLifecycleAction = "start" | "restart" | "stop";
export type BridgeManagedPermissionKind = "screen-recording" | "accessibility";

export interface BridgeManagedRunInput {
  readonly target: string;
  readonly action: BridgeManagedLifecycleAction;
}

export interface BridgeManagedRunResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface BridgeManagedPermissionInput {
  readonly target: string;
  readonly kind: BridgeManagedPermissionKind;
}

export interface BridgeManagedPrepareCaptureInput {
  readonly target: string;
  readonly windowId: string;
}

export type BridgeManagedPrepareCaptureResult =
  | { readonly ok: true; readonly expiresInMs: number }
  | { readonly ok: false; readonly reason: "screen-recording-permission" | "unavailable" };

export interface BridgeWslDistro {
  readonly name: string;
  readonly version: 1 | 2 | null;
  readonly running: boolean;
  readonly managed: boolean;
}

export interface BridgeWslInspection {
  readonly distro: string;
  readonly user: string;
  readonly runtime: "ready" | "missing";
  readonly runtimeDirectory?: string;
  readonly missingTools: readonly string[];
  readonly existing: "none" | "stale" | "cli" | "this-desktop" | "other-desktop" | "unknown";
  readonly ownFleet: boolean;
}

export type BridgeManagedWslListResult =
  | { readonly ok: true; readonly distros: readonly BridgeWslDistro[]; readonly wsl2Unavailable?: boolean }
  | { readonly ok: false; readonly error: "failed" };

export type BridgeManagedWslInspectResult =
  | { readonly ok: true; readonly inspection: BridgeWslInspection }
  | { readonly ok: false; readonly error: "unusable" | "failed" };

export type BridgeManagedWslAddResult =
  | { readonly ok: true; readonly target: string }
  | { readonly ok: false; readonly error: "unusable" | "failed" };

/** One server the add window can offer. `address` is what `managedSshConnect` takes back. */
export interface BridgeSshCandidate { readonly address: string; readonly detail: string | null; }
export type BridgeSshConnectStep = "check" | "install" | "start" | "tunnel";
/**
 * Why a server did not connect. `fingerprint` is the key the person compares; `command` is one line for them to run in
 * a terminal. Both are shown, never executed or stored by the screen.
 */
export interface BridgeSshFailure {
  readonly reason: "host-unknown" | "host-changed" | "auth" | "not-found" | "unreachable" | "os" | "arch" | "libc" | "disk"
    | "occupied-cli" | "occupied-desktop" | "download" | "install" | "start" | "failed";
  readonly detail?: string;
  readonly fingerprint?: string;
  readonly command?: string;
}
export interface BridgeSshJob {
  readonly address: string;
  readonly step: BridgeSshConnectStep;
  readonly stepStartedAt: number;
  readonly result: null
    | { readonly ok: true; readonly target: string; readonly autostart: boolean | null; readonly claudeMissing: boolean }
    | { readonly ok: false; readonly failure: BridgeSshFailure };
}
export interface BridgeManagedSshListResult { readonly candidates: readonly BridgeSshCandidate[]; readonly jobs: readonly BridgeSshJob[]; }

export type BridgeManagedLifecycle = "running" | "stopped" | "starting" | "stopping" | "failed";
export type BridgeManagedPhase = ConsoleManagedPhase;
export type BridgeManagedUnmanage = "allowed" | "stop-first" | null;
export type BridgeManagedCheckToolsResult =
  | { readonly ok: true; readonly missingTools: readonly string[] }
  | { readonly ok: false };
export type BridgeManagedRelation = "this-desktop" | "other-desktop" | "cli" | "unknown";
export type BridgeManagedPath = "loopback" | "wsl" | "ssh";
export type BridgeManagedFailure =
  | "build-tools"
  | "download"
  | "install"
  | "start"
  | "other-owner"
  | "stop";
export type BridgeOsPermissionStatus =
  | "granted"
  | "denied"
  | "not-determined"
  | "restricted"
  | "not-applicable";

/**
 * 화면 관리 대화상자에 내려 주는 정제된 관리 Console 상세 DTO.
 * 서버 출처·호스트·포트·파일 경로·인증서 지문·명령 문자열을 절대 싣지 않는다.
 */
export interface BridgeManagedConsoleDetails {
  readonly target: string;
  readonly label: string;
  readonly home: boolean;
  readonly version: string | null;
  readonly management: BridgeManagedRelation;
  readonly path: BridgeManagedPath;
  readonly lifecycle: BridgeManagedLifecycle | null;
  readonly phase: ConsoleManagedPhase | null;
  readonly phaseStartedAt: number | null;
  readonly revision: number;
  readonly missingTools: readonly string[] | null;
  readonly unmanage: BridgeManagedUnmanage;
  readonly actions: readonly BridgeManagedLifecycleAction[];
  readonly installing: boolean;
  readonly updating: boolean;
  readonly takeover: boolean;
  readonly removable: boolean;
  readonly failure: BridgeManagedFailure | null;
  readonly unverified: boolean;
  readonly maintenance: { readonly kind: "node-only" | "migrate-legacy"; readonly installed: string; readonly target: string } | null;
  /** Only for a server reached over SSH. `link` says why it is not connected; `autostart` is null where the server cannot. */
  readonly ssh?: { readonly link: BridgeSshFailure["reason"] | null; readonly connected: boolean; readonly autostart: boolean | null };
  readonly permissions?: {
    readonly screenRecording: BridgeOsPermissionStatus;
    readonly accessibility: BridgeOsPermissionStatus;
  };
}

export interface BridgeManagedDetailsChangedEvent {
  readonly target: string;
  readonly details: BridgeManagedConsoleDetails | null;
}

export interface BridgeBrowserOpenHandoffEvent {
  readonly connectionId?: string | null;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
}

const MAX_SSH_ADDRESS_LENGTH = 400;
export const MAX_WSL_DISTRO_NAME_LENGTH = 128;

export const DEFAULT_DEVICE_STORAGE_MAX_BYTES = 5 * 1024 * 1024;
export const MAX_STORAGE_BATCH_ENTRIES = 64;
export const MAX_STORAGE_KEY_LENGTH = 256;
export const MIN_TITLE_BAR_BAND_HEIGHT = 24;
export const MAX_TITLE_BAR_BAND_HEIGHT = 128;

const BCP47_LOCALE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;
/** `shell.setAppearance`의 sRGB 16진수 색 형식(`#rrggbb` 또는 `#rrggbbaa`). */
export const SRGB_HEX_COLOR_PATTERN = /^#(?:[\da-fA-F]{6}|[\da-fA-F]{8})$/u;
const MANAGED_TARGET_ID_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/u;
const CAPTURE_WINDOW_ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/u;
const MAX_URL_LENGTH = 4096;

/**
 * Node `Buffer`와 브라우저 `TextEncoder` 없이 동일한 UTF-8 바이트 수를 센다.
 * 렌더러(`shell.storage.set` 동기 상한 검사)와 메인(`device-storage.ts`)이 같은 결과를 낸다.
 */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function computeStorageBytes(entries: Readonly<Record<string, string>>): number {
  let total = 0;
  for (const [key, value] of Object.entries(entries)) {
    total += utf8ByteLength(key) + utf8ByteLength(value);
  }
  return total;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateEmptyObject(raw: unknown): Record<string, never> | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  return Object.keys(raw).length === 0 ? {} : null;
}

export function isSrgbHexColor(value: unknown): value is string {
  return typeof value === "string" && SRGB_HEX_COLOR_PATTERN.test(value);
}

function validateLocaleArgs(raw: unknown): { readonly locale: string } | null {
  if (!isPlainRecord(raw)) return null;
  const { locale } = raw;
  if (typeof locale !== "string" || locale.length === 0 || locale.length > 32 || !BCP47_LOCALE_PATTERN.test(locale)) {
    return null;
  }
  return { locale };
}

function validateAppearanceArgs(raw: unknown): BridgeAppearanceInput | null {
  if (!isPlainRecord(raw)) return null;
  const { scheme, background, foreground, surfaces } = raw;
  if (scheme !== "light" && scheme !== "dark") return null;
  if (!isSrgbHexColor(background) || !isSrgbHexColor(foreground)) return null;
  if (surfaces === undefined) {
    return { scheme, background, foreground };
  }
  if (!isPlainRecord(surfaces)) return null;
  const { bg, bgDeep, surface, scrim } = surfaces;
  if (!isSrgbHexColor(bg) || !isSrgbHexColor(bgDeep) || !isSrgbHexColor(surface) || !isSrgbHexColor(scrim)) {
    return null;
  }
  return { scheme, background, foreground, surfaces: { bg, bgDeep, surface, scrim } };
}

function validateStorageSetArgs(raw: unknown): BridgeStorageSetInput | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.entries)) return null;
  if (raw.entries.length === 0 || raw.entries.length > MAX_STORAGE_BATCH_ENTRIES) return null;
  const entries: BridgeStorageEntry[] = [];
  for (const item of raw.entries) {
    if (!isPlainRecord(item)) return null;
    const { key, value } = item;
    if (typeof key !== "string" || key.length === 0 || key.length > MAX_STORAGE_KEY_LENGTH || key.includes("\0")) {
      return null;
    }
    if (value !== null && typeof value !== "string") return null;
    entries.push({ key, value });
  }
  return { entries };
}

/** `src/window-policy.ts`의 바깥 링크 정책(`http:`·`https:`만 허용)과 같은 허용 범위. */
export function isAllowedExternalUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH || /[\u0000-\u001f\u007f\s]/u.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function validateOpenExternalArgs(raw: unknown): { readonly url: string } | null {
  if (!isPlainRecord(raw) || typeof raw.url !== "string") return null;
  if (!isAllowedExternalUrl(raw.url)) return null;
  return { url: raw.url };
}

function validateTitleBarSetBandArgs(raw: unknown): { readonly height: number } | null {
  if (!isPlainRecord(raw)) return null;
  const { height } = raw;
  if (typeof height !== "number" || !Number.isFinite(height) || height < MIN_TITLE_BAR_BAND_HEIGHT || height > MAX_TITLE_BAR_BAND_HEIGHT) {
    return null;
  }
  return { height: Math.round(height) };
}

function validateTitleBarSetBackdropTransparentArgs(raw: unknown): { readonly transparent: boolean } | null {
  if (!isPlainRecord(raw) || typeof raw.transparent !== "boolean") return null;
  return { transparent: raw.transparent };
}

function validateManagedRunArgs(raw: unknown): BridgeManagedRunInput | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.target !== "string" || !MANAGED_TARGET_ID_PATTERN.test(raw.target)) return null;
  if (raw.action !== "start" && raw.action !== "restart" && raw.action !== "stop") return null;
  return { target: raw.target, action: raw.action };
}

function validateManagedTargetArgs(raw: unknown): { readonly target: string } | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.target !== "string" || !MANAGED_TARGET_ID_PATTERN.test(raw.target)) return null;
  return { target: raw.target };
}

function validateManagedPermissionArgs(raw: unknown): BridgeManagedPermissionInput | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.target !== "string" || !MANAGED_TARGET_ID_PATTERN.test(raw.target)) return null;
  if (raw.kind !== "screen-recording" && raw.kind !== "accessibility") return null;
  return { target: raw.target, kind: raw.kind };
}

function validateManagedPrepareCaptureArgs(raw: unknown): BridgeManagedPrepareCaptureInput | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.target !== "string" || !MANAGED_TARGET_ID_PATTERN.test(raw.target)) return null;
  if (typeof raw.windowId !== "string" || !CAPTURE_WINDOW_ID_PATTERN.test(raw.windowId)) return null;
  return { target: raw.target, windowId: raw.windowId };
}

function validateManagedWslDistroArgs(raw: unknown): { readonly distro: string } | null {
  if (!isPlainRecord(raw) || typeof raw.distro !== "string") return null;
  const distro = raw.distro.trim();
  if (distro.length === 0 || distro.length > MAX_WSL_DISTRO_NAME_LENGTH || /[\u0000-\u001f\u007f]/u.test(distro)) {
    return null;
  }
  return { distro };
}

function validateSshAddressArgs(raw: unknown): { readonly address: string } | null {
  if (!isPlainRecord(raw) || Object.keys(raw).length !== 1 || typeof raw.address !== "string") return null;
  const address = raw.address.trim();
  return address.length > 0 && address.length <= MAX_SSH_ADDRESS_LENGTH && !/[\u0000-\u001f\u007f]/u.test(address) ? { address } : null;
}

function validateManagedOpenLogsFolderArgs(raw: unknown): { readonly target?: string } | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0) return {};
  if (keys.length === 1 && keys[0] === "target") {
    if (raw.target === undefined) return {};
    if (typeof raw.target !== "string" || !MANAGED_TARGET_ID_PATTERN.test(raw.target)) return null;
    return { target: raw.target };
  }
  return null;
}

function defineShellAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

function defineEvent<TTopic extends string, TSubscribeMethod extends string, TPayload>(
  topic: TTopic,
  subscribeMethod: TSubscribeMethod,
  policy: {
    readonly audience?: BridgeEventAudience;
    readonly windowScoped?: boolean;
    readonly surfaceScoped?: boolean;
  } = {},
): BridgeEventSpec<TTopic, TSubscribeMethod, TPayload> {
  return {
    topic,
    subscribeMethod,
    ...(policy.audience !== undefined ? { audience: policy.audience } : {}),
    ...(policy.windowScoped !== undefined ? { windowScoped: policy.windowScoped } : {}),
    ...(policy.surfaceScoped !== undefined ? { surfaceScoped: policy.surfaceScoped } : {}),
  };
}

/**
 * `shell` 도메인 고정 동작 목록.
 * 처리기가 구현된 동작만 올린다(처리기가 없는 동작은 목록에 넣지 않는다).
 * 키 이름은 `window.fleetDesktop.shell.<method>`와 1:1로 대응한다.
 */
export const SHELL_BRIDGE_ACTIONS = {
  signalReady: defineShellAction<"shell.signalReady", Record<string, never>, { readonly ok: true }>({
    name: "shell.signalReady",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  setLocale: defineShellAction<"shell.setLocale", { readonly locale: string }, { readonly ok: true }>({
    name: "shell.setLocale",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validateLocaleArgs,
  }),
  setAppearance: defineShellAction<"shell.setAppearance", BridgeAppearanceInput, { readonly ok: true }>({
    name: "shell.setAppearance",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validateAppearanceArgs,
  }),
  storageSet: defineShellAction<"shell.storageSet", BridgeStorageSetInput, BridgeStorageSetResult>({
    name: "shell.storageSet",
    budget: { capacity: 60, refillPerSecond: 60 },
    detachedAllowed: false,
    validate: validateStorageSetArgs,
  }),
  openLocalPath: defineShellAction<"shell.openLocalPath", { readonly path: string }, BridgeOpenExternalResult>({
    name: "shell.openLocalPath",
    budget: { capacity: 3, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: (raw) => isPlainRecord(raw) && typeof raw.path === "string" && raw.path.length > 0 && raw.path.length <= 4096
      ? { path: raw.path } : null,
  }),
  openExternal: defineShellAction<"shell.openExternal", { readonly url: string }, BridgeOpenExternalResult>({
    name: "shell.openExternal",
    budget: { capacity: 5, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validateOpenExternalArgs,
  }),
  windowMinimize: defineShellAction<"shell.windowMinimize", Record<string, never>, { readonly ok: true }>({
    name: "shell.windowMinimize",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: true,
    validate: validateEmptyObject,
  }),
  windowToggleMaximize: defineShellAction<"shell.windowToggleMaximize", Record<string, never>, { readonly ok: true }>({
    name: "shell.windowToggleMaximize",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: true,
    validate: validateEmptyObject,
  }),
  windowClose: defineShellAction<"shell.windowClose", Record<string, never>, { readonly ok: true }>({
    name: "shell.windowClose",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: true,
    validate: validateEmptyObject,
  }),
  titleBarSetBand: defineShellAction<"shell.titleBarSetBand", { readonly height: number }, { readonly ok: true }>({
    name: "shell.titleBarSetBand",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validateTitleBarSetBandArgs,
  }),
  titleBarSetBackdropTransparent: defineShellAction<
    "shell.titleBarSetBackdropTransparent",
    { readonly transparent: boolean },
    { readonly ok: true }
  >({
    name: "shell.titleBarSetBackdropTransparent",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validateTitleBarSetBackdropTransparentArgs,
  }),
  managedRun: defineShellAction<"shell.managedRun", BridgeManagedRunInput, BridgeManagedRunResult>({
    name: "shell.managedRun",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate: validateManagedRunArgs,
  }),
  managedRequestPermission: defineShellAction<
    "shell.managedRequestPermission",
    BridgeManagedPermissionInput,
    { readonly ok: boolean }
  >({
    name: "shell.managedRequestPermission",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate: validateManagedPermissionArgs,
  }),
  managedPrepareCapture: defineShellAction<
    "shell.managedPrepareCapture",
    BridgeManagedPrepareCaptureInput,
    BridgeManagedPrepareCaptureResult
  >({
    name: "shell.managedPrepareCapture",
    budget: { capacity: 6, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateManagedPrepareCaptureArgs,
  }),
  managedClearCapture: defineShellAction<
    "shell.managedClearCapture",
    Record<string, never>,
    { readonly ok: true }
  >({
    name: "shell.managedClearCapture",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  chooseStartupConsole: defineShellAction<"shell.chooseStartupConsole", Record<string, never>, { readonly target: string | null }>({
    name: "shell.chooseStartupConsole",
    budget: { capacity: 2, refillPerSecond: 0.2 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  managedWslList: defineShellAction<
    "shell.managedWslList",
    Record<string, never>,
    BridgeManagedWslListResult
  >({
    name: "shell.managedWslList",
    budget: { capacity: 6, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  managedWslInspect: defineShellAction<
    "shell.managedWslInspect",
    { readonly distro: string },
    BridgeManagedWslInspectResult
  >({
    name: "shell.managedWslInspect",
    budget: { capacity: 6, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateManagedWslDistroArgs,
  }),
  managedWslAdd: defineShellAction<"shell.managedWslAdd", { readonly distro: string }, BridgeManagedWslAddResult>({
    name: "shell.managedWslAdd",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate: validateManagedWslDistroArgs,
  }),
  managedGetDetails: defineShellAction<
    "shell.managedGetDetails",
    { readonly target: string },
    { readonly details: BridgeManagedConsoleDetails | null }
  >({
    name: "shell.managedGetDetails",
    budget: { capacity: 15, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validateManagedTargetArgs,
  }),
  managedCheckTools: defineShellAction<
    "shell.managedCheckTools",
    { readonly target: string },
    BridgeManagedCheckToolsResult
  >({
    name: "shell.managedCheckTools",
    budget: { capacity: 6, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateManagedTargetArgs,
  }),
  managedTakeOver: defineShellAction<"shell.managedTakeOver", { readonly target: string }, BridgeManagedRunResult>({
    name: "shell.managedTakeOver",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate: validateManagedTargetArgs,
  }),
  managedMaintenance: defineShellAction<"shell.managedMaintenance", { readonly target: string; readonly kind: "node-only" | "migrate-legacy" }, BridgeManagedRunResult>({
    name: "shell.managedMaintenance",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate(raw) {
      const target = validateManagedTargetArgs(raw);
      if (!target || !isPlainRecord(raw) || Object.keys(raw).length !== 2 || (raw.kind !== "node-only" && raw.kind !== "migrate-legacy")) return null;
      return { target: target.target, kind: raw.kind };
    },
  }),
  managedRemove: defineShellAction<"shell.managedRemove", { readonly target: string }, BridgeManagedRunResult>({
    name: "shell.managedRemove",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate: validateManagedTargetArgs,
  }),
  managedSshList: defineShellAction<"shell.managedSshList", Record<string, never>, BridgeManagedSshListResult>({
    name: "shell.managedSshList",
    budget: { capacity: 6, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateEmptyObject,
  }),
  managedSshConnect: defineShellAction<"shell.managedSshConnect", { readonly address: string }, { readonly job: BridgeSshJob | null }>({
    name: "shell.managedSshConnect",
    budget: { capacity: 6, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate: validateSshAddressArgs,
  }),
  managedSshTrust: defineShellAction<"shell.managedSshTrust", { readonly address: string; readonly fingerprint: string }, BridgeManagedRunResult>({
    name: "shell.managedSshTrust",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate(raw) {
      if (!isPlainRecord(raw) || Object.keys(raw).length !== 2 || typeof raw.fingerprint !== "string" || !/^SHA256:[A-Za-z0-9+/]{43}$/u.test(raw.fingerprint)) return null;
      const target = validateSshAddressArgs({ address: raw.address });
      return target ? { ...target, fingerprint: raw.fingerprint } : null;
    },
  }),
  managedSshDismiss: defineShellAction<"shell.managedSshDismiss", { readonly address: string }, { readonly ok: true }>({
    name: "shell.managedSshDismiss",
    budget: { capacity: 8, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateSshAddressArgs,
  }),
  managedSetAutostart: defineShellAction<"shell.managedSetAutostart", { readonly target: string; readonly on: boolean }, BridgeManagedRunResult>({
    name: "shell.managedSetAutostart",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate(raw) {
      if (!isPlainRecord(raw) || Object.keys(raw).length !== 2 || typeof raw.on !== "boolean") return null;
      const target = validateManagedTargetArgs({ target: raw.target });
      return target ? { target: target.target, on: raw.on } : null;
    },
  }),
  managedUninstall: defineShellAction<"shell.managedUninstall", { readonly target: string }, BridgeManagedRunResult>({
    name: "shell.managedUninstall",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    validate: validateManagedTargetArgs,
  }),
  managedOpenLogsFolder: defineShellAction<
    "shell.managedOpenLogsFolder",
    { readonly target?: string },
    { readonly ok: true }
  >({
    name: "shell.managedOpenLogsFolder",
    budget: { capacity: 4, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateManagedOpenLogsFolderArgs,
  }),
} as const;

export const SHELL_BRIDGE_EVENTS = {
  "shell.insetsChanged": defineEvent<"shell.insetsChanged", "shellInsetsChanged", BridgeInsets>(
    "shell.insetsChanged",
    "shellInsetsChanged",
    { audience: "main" },
  ),
  "shell.windowStateChanged": defineEvent<"shell.windowStateChanged", "shellWindowStateChanged", BridgeWindowState>(
    "shell.windowStateChanged",
    "shellWindowStateChanged",
    { audience: "both", windowScoped: true },
  ),
  "shell.titleBarCutoutsChanged": defineEvent<
    "shell.titleBarCutoutsChanged",
    "shellTitleBarCutoutsChanged",
    BridgeTitleBarCutouts
  >("shell.titleBarCutoutsChanged", "shellTitleBarCutoutsChanged", { audience: "both", windowScoped: true }),
  "shell.storagePrefixRemoved": defineEvent<
    "shell.storagePrefixRemoved",
    "shellStoragePrefixRemoved",
    { readonly prefix: string }
  >("shell.storagePrefixRemoved", "shellStoragePrefixRemoved", { audience: "main" }),
  "shell.managedTargetsChanged": defineEvent<
    "shell.managedTargetsChanged",
    "shellManagedTargetsChanged",
    { readonly targets: readonly string[] }
  >("shell.managedTargetsChanged", "shellManagedTargetsChanged", { audience: "main" }),
  "shell.managedDetailsChanged": defineEvent<
    "shell.managedDetailsChanged",
    "shellManagedDetailsChanged",
    BridgeManagedDetailsChangedEvent
  >("shell.managedDetailsChanged", "shellManagedDetailsChanged", { audience: "main" }),
  "shell.managedSshJobsChanged": defineEvent<
    "shell.managedSshJobsChanged",
    "shellManagedSshJobsChanged",
    { readonly jobs: readonly BridgeSshJob[] }
  >("shell.managedSshJobsChanged", "shellManagedSshJobsChanged", { audience: "main" }),
  "shell.openBrowserHandoff": defineEvent<
    "shell.openBrowserHandoff",
    "shellOpenBrowserHandoff",
    BridgeBrowserOpenHandoffEvent
  >("shell.openBrowserHandoff", "shellOpenBrowserHandoff", { audience: "main" }),
} as const;
