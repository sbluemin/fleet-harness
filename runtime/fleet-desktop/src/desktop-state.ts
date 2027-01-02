import fs from "node:fs";
import path from "node:path";
import { isViewerCaptureQuality, type ViewerCaptureQuality } from "@fleet-console/protocol/desktop";

import {
  isValidCompanionShortcutAccelerator,
  normalizeCompanionBehaviorPreferences,
  type CompanionBehaviorPreferences,
  isValidCompanionOutId,
  type CompanionDeskPins,
  type CompanionOutCommodore,
  type CompanionSavedPosition,
} from "../bridge/companion.js";
import { isValidConnectionId } from "../bridge/connections.js";
import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";

export const DEFAULT_ZOOM_LEVEL = 0;
export const MIN_ZOOM_LEVEL = -3;
export const MAX_ZOOM_LEVEL = 3;

/** Chromium 줌 레벨을 배율로 바꾼다 — 레벨 한 칸이 1.2배다(webContents.setZoomLevel과 같은 식). */
export function zoomFactorForLevel(zoomLevel: number): number {
  return 1.2 ** clampZoomLevel(zoomLevel);
}

interface DesktopStateFileSystem {
  readFileSync(path: string, encoding: "utf8"): string;
  mkdirSync(path: string, options: { recursive: true }): string | undefined;
  writeFileSync(path: string, data: string, encoding: "utf8"): void;
  renameSync(oldPath: string, newPath: string): void;
}

export interface ZoomState {
  load(): number;
  save(zoomLevel: number): void;
}

/** 플릿 브라우저 탭 표시줄의 모양 — 세로 레일을 펼쳐 두는가, 세로인가 가로인가, 접힌 레일이 포인터에 스스로 펼쳐지는가. */
export interface BrowserStripPrefs {
  readonly pinned: boolean;
  readonly orientation: "vertical" | "horizontal";
  readonly autoExpand: boolean;
}

export interface BrowserStripStore {
  load(): BrowserStripPrefs | null;
  save(prefs: BrowserStripPrefs): void;
}

/** 독립 플릿 브라우저 창의 마지막 자리와 크기. */
export interface SavedBrowserWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly maximized?: boolean;
}

export interface BrowserWindowBoundsStore {
  load(): SavedBrowserWindowBounds | null;
  save(bounds: SavedBrowserWindowBounds): void;
}

/** 원격 브라우저 시청 스트리밍 화질 — 이 기계의 선호다. */
export interface BrowserViewerStore {
  load(): ViewerCaptureQuality;
  save(quality: ViewerCaptureQuality): void;
}

/** 화면이 알린 마지막 BCP 47 언어 태그 — 런타임 자기 UI·네이티브 메뉴·트레이가 다음 기동에도 따른다. */
export interface LocaleStore {
  load(): string | null;
  save(locale: string): void;
}

/** 데스크톱 컴패니언 설정 — 상시 동작하며 숨김 여부와 자리·단축키를 기억한다. */
export interface CompanionShortcutPrefs {
  readonly enabled: boolean;
  readonly accelerator: string;
}

export interface CompanionDisplayRef {
  readonly displayId: number;
  readonly label?: string;
}

export interface CompanionPrefs {
  /** 모니터마다 사람이 마지막으로 둔 콘솔 창. `x`와 `y`는 그 모니터의 왼쪽 위에서 잰다. */
  readonly consolePlaces?: readonly (CompanionDisplayRef & CompanionBounds)[];
  /** 콘솔 창을 마지막에 둔 모니터. 제독을 거치지 않고 콘솔을 다시 열 때 이 모니터로 복원한다. */
  readonly consoleDisplay?: CompanionDisplayRef;
  /** 모니터를 나누지 않던 때의 창 크기. 아직 기억이 없는 모니터의 처음 크기로 쓴다. */
  readonly chatSize?: { readonly width: number; readonly height: number };
  /** 모니터를 나누지 않던 때의 창 자리. 기억이 없는 모니터에 이 자리가 있으면 쓴다. */
  readonly chatPlace?: { readonly x: number; readonly y: number };
  readonly displayId?: number;
  /** 제독을 둔 모니터 이름. macOS에서 모니터를 다시 꽂아 번호가 바뀌어도 같은 모니터로 돌아가는 데 쓴다. */
  readonly displayLabel?: string;
  /** 사람이 마지막으로 놓은 제독의 자리. */
  readonly position?: CompanionSavedPosition;
  readonly shortcut?: CompanionShortcutPrefs;
  readonly preferences?: CompanionBehaviorPreferences;
  /** 구버전 `preferences.smoothMotion === true`를 `settings.json`으로 옮기기 전까지 보존하는 일회성 표시. */
  readonly legacySmoothMotion?: true;
  /** 사람이 제독을 숨겨 두었다. 앱을 다시 켜거나 업데이트로 재시작해도 유지한다. */
  readonly snoozed?: boolean;
  /** 이번 업데이트에서 넣어 둔 제독을 기본 꺼냄으로 한 번 맞췄다. 그 뒤 다시 넣으면 유지한다. */
  readonly admiralDefaultRestored?: true;
  /** 바탕화면에 꺼내 둔 사령관과 단체방, 그 자리. */
  readonly commodores?: readonly (Pick<CompanionOutCommodore, "connectionId" | "commodoreId" | "position"> & { readonly placedByUser?: boolean })[];
  /** 바탕화면의 두 칸 가운데 고정해 둔 것. 없으면 처음 값이다. */
  readonly deskPins?: CompanionDeskPins;
  readonly enabled: boolean;
}

export interface CompanionStateStore {
  load(): CompanionPrefs;
  save(prefs: CompanionPrefs): void;
}

/** desktop-state.json 한 파일을 줌·브라우저 탭 표시줄·언어·컴패니언이 나눠 쓴다 — 한쪽을 쓸 때 다른 쪽을 지우지 않는다. */
export interface DesktopState {
  readonly zoom: ZoomState;
  readonly browserStrip: BrowserStripStore;
  readonly browserWindowBounds: BrowserWindowBoundsStore;
  readonly browserViewer: BrowserViewerStore;
  readonly locale: LocaleStore;
  readonly companion: CompanionStateStore;
}

export function clampZoomLevel(zoomLevel: number): number {
  if (!Number.isFinite(zoomLevel)) return DEFAULT_ZOOM_LEVEL;
  return Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, zoomLevel));
}

interface PersistedDesktopState {
  zoomLevel?: number;
  browserStrip?: BrowserStripPrefs;
  browserWindowBounds?: SavedBrowserWindowBounds;
  viewerQuality?: ViewerCaptureQuality;
  locale?: string;
  companion?: CompanionPrefs;
}

const LOCALE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;

export function createDesktopState(statePath: string, fileSystem: DesktopStateFileSystem = fs): DesktopState {
  const temporaryPath = `${statePath}.tmp`;
  // 필드마다 따로 검증한다 — 깨진 줌 값이 컴패니언을, 깨진 컴패니언 값이 줌을 버리게 하지 않는다.
  const read = (): PersistedDesktopState => {
    try {
      const parsed: unknown = JSON.parse(fileSystem.readFileSync(statePath, "utf8"));
      if (typeof parsed !== "object" || parsed === null) return {};
      const record = parsed as Record<string, unknown>;
      const state: PersistedDesktopState = {};
      if (typeof record.zoomLevel === "number") state.zoomLevel = record.zoomLevel;
      const browserStrip = parseBrowserStrip(record.browserStrip);
      if (browserStrip) state.browserStrip = browserStrip;
      const browserWindowBounds = parseBrowserWindowBounds(record.browserWindowBounds);
      if (browserWindowBounds) state.browserWindowBounds = browserWindowBounds;
      if (isViewerCaptureQuality(record.viewerQuality)) state.viewerQuality = record.viewerQuality;
      if (typeof record.locale === "string" && record.locale.length <= 32 && LOCALE_PATTERN.test(record.locale)) {
        state.locale = record.locale;
      }
      const companion = parseCompanionPrefs(record.companion);
      if (companion) state.companion = companion;
      return state;
    } catch {
      return {};
    }
  };
  const write = (patch: PersistedDesktopState): void => {
    try {
      fileSystem.mkdirSync(path.dirname(statePath), { recursive: true });
      const next = { ...read(), ...patch };
      const stored = { ...next, ...(next.companion ? { companion: serializeCompanionPrefs(next.companion) } : {}) };
      fileSystem.writeFileSync(temporaryPath, `${JSON.stringify(stored)}\n`, "utf8");
      fileSystem.renameSync(temporaryPath, statePath);
    } catch {
      // 영속은 최선 노력이다 — 읽기 전용 userData가 Console을 멈추게 하지 않는다.
    }
  };
  return {
    zoom: {
      load: () => clampZoomLevel(read().zoomLevel ?? DEFAULT_ZOOM_LEVEL),
      save: (zoomLevel) => write({ zoomLevel: clampZoomLevel(zoomLevel) }),
    },
    browserStrip: {
      load: () => read().browserStrip ?? null,
      save: (prefs) => write({ browserStrip: { pinned: prefs.pinned, orientation: prefs.orientation, autoExpand: prefs.autoExpand } }),
    },
    browserWindowBounds: {
      load: () => read().browserWindowBounds ?? null,
      save: (bounds) => {
        const sanitized = parseBrowserWindowBounds(bounds);
        if (sanitized) write({ browserWindowBounds: sanitized });
      },
    },
    browserViewer: {
      load: () => read().viewerQuality ?? "balanced",
      save: (quality) => write({ viewerQuality: quality }),
    },
    locale: {
      load: () => read().locale ?? null,
      save: (locale) => {
        if (locale.length > 0 && locale.length <= 32 && LOCALE_PATTERN.test(locale)) write({ locale });
      },
    },
    companion: {
      load: () => read().companion ?? { enabled: true },
      save: (prefs) => write({ companion: prefs }),
    },
  };
}

/** 저장 파일에서 홈 제독의 자리를 가리키는 키. 사령관 자리를 함께 저장하던 때의 형식을 그대로 읽고 쓴다. */
const ADMIRAL_POSITION_KEY = "__admiral__";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serializeCompanionPrefs({ position, legacySmoothMotion, preferences, ...prefs }: CompanionPrefs): Record<string, unknown> {
  return {
    ...prefs,
    ...(preferences !== undefined
      ? { preferences: legacySmoothMotion ? { ...preferences, smoothMotion: true } : preferences }
      : legacySmoothMotion
        ? { preferences: { smoothMotion: true } }
        : {}),
    // snappedEdge가 없으면 이전 버전이 이 자리를 통째로 버린다.
    ...(position ? { actorPositions: { [ADMIRAL_POSITION_KEY]: { ...position, snappedEdge: null } } } : {}),
  };
}

function parseCompanionPrefs(value: unknown): CompanionPrefs | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  // 상시 컴패니언으로 통합된 뒤에는 옛 파일의 enabled: false도 켜진 상태로 읽는다.
  const enabled = true;
  const snoozed = record.snoozed === true ? true : undefined;
  const admiralDefaultRestored = record.admiralDefaultRestored === true ? true : undefined;
  const chatSize = parseSize(record.chatSize);
  const place = record.chatPlace;
  const chatPlace = isRecord(place) && isFiniteNumber(place.x) && isFiniteNumber(place.y) ? { x: place.x, y: place.y } : undefined;
  const consolePlaces = Array.isArray(record.consolePlaces) ? record.consolePlaces.flatMap((entry: unknown) => {
    const size = parseSize(entry);
    return size && isRecord(entry) && isFiniteNumber(entry.displayId) && isFiniteNumber(entry.x) && isFiniteNumber(entry.y)
      ? [{ displayId: entry.displayId, ...(typeof entry.label === "string" ? { label: entry.label } : {}), x: entry.x, y: entry.y, ...size }] : [];
  }) : [];
  const rawConsoleDisplay = record.consoleDisplay;
  const consoleDisplay: CompanionDisplayRef | undefined = isRecord(rawConsoleDisplay) && isFiniteNumber(rawConsoleDisplay.displayId)
    ? {
        displayId: Math.trunc(rawConsoleDisplay.displayId),
        ...(typeof rawConsoleDisplay.label === "string" && rawConsoleDisplay.label.length > 0 ? { label: rawConsoleDisplay.label } : {}),
      }
    : undefined;
  const displayId = isFiniteNumber(record.displayId) ? Math.trunc(record.displayId) : undefined;
  const displayLabel = typeof record.displayLabel === "string" && record.displayLabel.length > 0 ? record.displayLabel : undefined;
  const saved = isRecord(record.actorPositions) ? record.actorPositions[ADMIRAL_POSITION_KEY] : undefined;
  const position = parsePosition(saved);
  const commodores = Array.isArray(record.commodores) ? record.commodores.flatMap((entry: unknown) => {
    if (!isRecord(entry) || !isValidConnectionId(entry.connectionId) || !isValidCompanionOutId(entry.commodoreId)) return [];
    const at = parsePosition(entry.position);
    return at ? [{ connectionId: entry.connectionId, commodoreId: entry.commodoreId, position: at, ...(typeof entry.placedByUser === "boolean" ? { placedByUser: entry.placedByUser } : {}) }] : [];
  }) : [];
  const pins = record.deskPins;
  const deskPins = isRecord(pins) && typeof pins.left === "boolean" && typeof pins.center === "boolean"
    ? { left: pins.left, center: pins.center } : undefined;
  let shortcut: CompanionShortcutPrefs | undefined;
  const rawShortcut = record.shortcut;
  if (typeof rawShortcut === "object" && rawShortcut !== null && !Array.isArray(rawShortcut)) {
    const sc = rawShortcut as Record<string, unknown>;
    if (typeof sc.enabled === "boolean" && isValidCompanionShortcutAccelerator(sc.accelerator)) {
      shortcut = { enabled: sc.enabled, accelerator: sc.accelerator.trim() };
    }
  }
  let preferences: CompanionBehaviorPreferences | undefined;
  let legacySmoothMotion: true | undefined;
  if (isRecord(record.preferences)) {
    preferences = normalizeCompanionBehaviorPreferences(record.preferences);
    if (record.preferences.smoothMotion === true) legacySmoothMotion = true;
    // 없어진 '현재 자리 고정'은 제독에게 '가만히'와 같았다.
    if (record.preferences.roamRange === "pinned" || (isRecord(saved) && saved.pinned === true)) {
      preferences = { ...preferences, motionMode: "still" };
    }
  }
  return {
    enabled,
    ...(snoozed ? { snoozed } : {}),
    ...(admiralDefaultRestored ? { admiralDefaultRestored } : {}),
    ...(deskPins ? { deskPins } : {}),
    ...(chatSize ? { chatSize } : {}),
    ...(chatPlace ? { chatPlace } : {}),
    ...(consolePlaces.length > 0 ? { consolePlaces } : {}),
    ...(consoleDisplay ? { consoleDisplay } : {}),
    ...(displayId !== undefined ? { displayId } : {}),
    ...(displayLabel !== undefined ? { displayLabel } : {}),
    ...(position ? { position } : {}),
    ...(shortcut ? { shortcut } : {}),
    ...(preferences ? { preferences } : {}),
    ...(legacySmoothMotion ? { legacySmoothMotion } : {}),
    ...(commodores.length > 0 ? { commodores } : {}),
  };
}

function parseSize(value: unknown): { readonly width: number; readonly height: number } | undefined {
  return isRecord(value) && isFiniteNumber(value.width) && value.width > 0 && isFiniteNumber(value.height) && value.height > 0
    ? { width: value.width, height: value.height }
    : undefined;
}

function parsePosition(value: unknown): CompanionSavedPosition | undefined {
  return isRecord(value) && isFiniteNumber(value.xRatio) && isFiniteNumber(value.yRatio)
    ? { xRatio: Math.min(1, Math.max(0, value.xRatio)), yRatio: Math.min(1, Math.max(0, value.yRatio)) }
    : undefined;
}

function parseBrowserStrip(value: unknown): BrowserStripPrefs | null {
  if (typeof value !== "object" || value === null) return null;
  const { pinned, orientation, autoExpand } = value as Record<string, unknown>;
  if (typeof pinned !== "boolean" || typeof autoExpand !== "boolean" || (orientation !== "vertical" && orientation !== "horizontal")) return null;
  return { pinned, orientation, autoExpand };
}

function parseBrowserWindowBounds(value: unknown): SavedBrowserWindowBounds | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height, maximized } = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) return null;
  if (width <= 0 || height <= 0) return null;
  if (maximized !== undefined && typeof maximized !== "boolean") return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    ...(maximized ? { maximized: true } : {}),
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
